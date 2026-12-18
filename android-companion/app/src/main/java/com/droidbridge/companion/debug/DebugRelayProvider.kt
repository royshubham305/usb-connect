package com.droidbridge.companion.debug

import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle
import com.droidbridge.companion.BuildConfig
import java.security.MessageDigest

/**
 * Exported door for debug events from other apps on this phone.
 * One way only. It accepts the known call methods, proves the caller from
 * the Binder UID and signing certificate, stores nothing before approval,
 * and never returns stored events to calling apps.
 *
 * Methods: "hello" and "submit_events".
 * Extras in: package_name, sdk_version, protocol_version, events.
 * Bundle out: state, protocol_min, protocol_max, companion_version,
 * accepted_ids, duplicate_ids, rejected_ids, rejected_count,
 * retry_later, retry_after_ms, message.
 */
class DebugRelayProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val ctx = context ?: return errorBundle("Companion is not ready.")
        return try {
            val caller = resolveCaller(extras)
                ?: return errorBundle("Caller identity could not be proven.")
            val protocolVersion = extras?.getString(KEY_PROTOCOL_VERSION).orEmpty()
            val service = RelayHub.core(ctx).service
            val reply = when (method) {
                METHOD_HELLO -> service.hello(caller, protocolVersion)
                METHOD_SUBMIT -> {
                    val events = extras?.getStringArrayList(KEY_EVENTS)?.toList()
                        ?: emptyList()
                    service.submit(caller, protocolVersion, events)
                }
                else -> return errorBundle("Unknown relay method.")
            }
            replyBundle(reply)
        } catch (_: Exception) {
            errorBundle("Relay call failed.")
        }
    }

    private fun resolveCaller(extras: Bundle?): RelayCaller? {
        val ctx = context ?: return null
        val pm = ctx.packageManager
        val uid = Binder.getCallingUid()
        val uidPackages = pm.getPackagesForUid(uid)?.toSet().orEmpty()
        if (uidPackages.isEmpty()) return null
        val claimed = extras?.getString(KEY_PACKAGE_NAME)?.takeIf { it.isNotBlank() }
            ?: uidPackages.singleOrNull()
            ?: return null
        if (claimed !in uidPackages) return null
        val digest = signingCertDigest(pm, claimed) ?: return null
        val label = try {
            val info = pm.getApplicationInfo(claimed, 0)
            pm.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            claimed
        }
        return RelayCaller(
            claimedPackage = claimed,
            uidPackages = uidPackages,
            certDigest = digest,
            appLabel = label
        )
    }

    private fun signingCertDigest(pm: PackageManager, packageName: String): String? {
        return try {
            val certBytes: ByteArray? =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    val info = pm.getPackageInfo(
                        packageName, PackageManager.GET_SIGNING_CERTIFICATES
                    )
                    info.signingInfo?.apkContentsSigners?.firstOrNull()?.toByteArray()
                } else {
                    @Suppress("DEPRECATION")
                    val info = pm.getPackageInfo(
                        packageName, PackageManager.GET_SIGNATURES
                    )
                    @Suppress("DEPRECATION")
                    info.signatures?.firstOrNull()?.toByteArray()
                }
            val bytes = certBytes ?: return null
            MessageDigest.getInstance("SHA-256").digest(bytes)
                .joinToString("") { "%02x".format(it) }
        } catch (_: Exception) {
            null
        }
    }

    private fun replyBundle(reply: RelayReply): Bundle = Bundle().apply {
        putString(KEY_STATE, reply.state)
        putString(KEY_PROTOCOL_MIN, RelayEventStore.PROTOCOL_VERSION)
        putString(KEY_PROTOCOL_MAX, RelayEventStore.PROTOCOL_VERSION)
        putString(KEY_COMPANION_VERSION, BuildConfig.VERSION_NAME)
        putStringArrayList(KEY_ACCEPTED_IDS, ArrayList(reply.acceptedIds))
        putStringArrayList(KEY_DUPLICATE_IDS, ArrayList(reply.duplicateIds))
        putStringArrayList(KEY_REJECTED_IDS, ArrayList(reply.rejectedIds))
        putInt(KEY_REJECTED_COUNT, reply.rejectedCount)
        putBoolean(KEY_RETRY_LATER, reply.retryLater)
        putLong(KEY_RETRY_AFTER_MS, reply.retryAfterMs)
        putString(KEY_MESSAGE, reply.message)
    }

    private fun errorBundle(message: String): Bundle = Bundle().apply {
        putString(KEY_STATE, RelayService.STATE_REJECTED)
        putString(KEY_PROTOCOL_MIN, RelayEventStore.PROTOCOL_VERSION)
        putString(KEY_PROTOCOL_MAX, RelayEventStore.PROTOCOL_VERSION)
        putString(KEY_MESSAGE, message)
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

    companion object {
        const val ACTION_DEBUG_RELAY = "com.droidbridge.action.DEBUG_RELAY"
        const val METHOD_HELLO = "hello"
        const val METHOD_SUBMIT = "submit_events"

        const val KEY_PACKAGE_NAME = "package_name"
        const val KEY_SDK_VERSION = "sdk_version"
        const val KEY_PROTOCOL_VERSION = "protocol_version"
        const val KEY_EVENTS = "events"

        const val KEY_STATE = "state"
        const val KEY_PROTOCOL_MIN = "protocol_min"
        const val KEY_PROTOCOL_MAX = "protocol_max"
        const val KEY_COMPANION_VERSION = "companion_version"
        const val KEY_ACCEPTED_IDS = "accepted_ids"
        const val KEY_DUPLICATE_IDS = "duplicate_ids"
        const val KEY_REJECTED_IDS = "rejected_ids"
        const val KEY_REJECTED_COUNT = "rejected_count"
        const val KEY_RETRY_LATER = "retry_later"
        const val KEY_RETRY_AFTER_MS = "retry_after_ms"
        const val KEY_MESSAGE = "message"
    }
}
