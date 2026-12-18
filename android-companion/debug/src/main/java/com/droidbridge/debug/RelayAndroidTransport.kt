package com.droidbridge.debug

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Finds the companion through its debug relay intent and talks to its
 * content provider. Discovery runs on every attempt, so installing or
 * removing the companion is picked up without restarting the host app.
 * No network and no new permissions.
 */
internal class RelayAndroidTransport private constructor(
    private val context: Context,
    private val packageName: String,
    private val authority: String
) : RelayTransport {

    override fun hello(): RelayReplyData? = call(METHOD_HELLO, null)

    override fun submit(eventJsonList: List<String>): RelayReplyData? =
        call(METHOD_SUBMIT, eventJsonList)

    private fun call(method: String, eventJsonList: List<String>?): RelayReplyData? {
        val extras = Bundle().apply {
            putString(KEY_PACKAGE_NAME, packageName)
            putString(KEY_SDK_VERSION, DroidBridge.SDK_VERSION)
            putString(KEY_PROTOCOL_VERSION, DroidBridge.PROTOCOL_VERSION)
            if (eventJsonList != null) {
                putStringArrayList(KEY_EVENTS, ArrayList(eventJsonList))
            }
        }
        val reply = try {
            context.contentResolver.call(
                Uri.parse("content://" + authority), method, null, extras
            )
        } catch (_: Exception) {
            null
        } ?: return null
        val state = reply.getString(KEY_STATE) ?: return null
        return RelayReplyData(
            state = state,
            acceptedIds = reply.getStringArrayList(KEY_ACCEPTED_IDS)?.toList().orEmpty(),
            duplicateIds = reply.getStringArrayList(KEY_DUPLICATE_IDS)?.toList().orEmpty(),
            rejectedIds = reply.getStringArrayList(KEY_REJECTED_IDS)?.toList().orEmpty(),
            rejectedCount = reply.getInt(KEY_REJECTED_COUNT, 0),
            retryLater = reply.getBoolean(KEY_RETRY_LATER, false),
            retryAfterMs = reply.getLong(KEY_RETRY_AFTER_MS, 0)
        )
    }

    companion object {

        /** Null when no companion is installed, so the state can say so. */
        fun createIfPresent(context: Context, packageName: String): RelayTransport? {
            val intent = Intent(RelayDiscovery.ACTION_DEBUG_RELAY)
            val resolved = try {
                context.packageManager.queryIntentContentProviders(intent, 0)
            } catch (_: Exception) {
                emptyList()
            }
            val candidates = resolved.mapNotNull { info ->
                val provider = info.providerInfo ?: return@mapNotNull null
                val authority = provider.authority ?: return@mapNotNull null
                RelayCandidate(provider.packageName, authority)
            }
            val chosen = RelayDiscovery.choose(candidates) ?: return null
            return RelayAndroidTransport(context, packageName, chosen.authority)
        }

        private const val METHOD_HELLO = "hello"
        private const val METHOD_SUBMIT = "submit_events"

        private const val KEY_PACKAGE_NAME = "package_name"
        private const val KEY_SDK_VERSION = "sdk_version"
        private const val KEY_PROTOCOL_VERSION = "protocol_version"
        private const val KEY_EVENTS = "events"

        private const val KEY_STATE = "state"
        private const val KEY_ACCEPTED_IDS = "accepted_ids"
        private const val KEY_DUPLICATE_IDS = "duplicate_ids"
        private const val KEY_REJECTED_IDS = "rejected_ids"
        private const val KEY_REJECTED_COUNT = "rejected_count"
        private const val KEY_RETRY_LATER = "retry_later"
        private const val KEY_RETRY_AFTER_MS = "retry_after_ms"
    }
}
