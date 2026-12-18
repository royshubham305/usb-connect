package com.droidbridge.companion.debug

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.File

enum class RelayAppState { PENDING, APPROVED, REVOKED }

data class RelayAppEntry(
    val packageName: String,
    val appLabel: String,
    val certDigest: String,
    val state: RelayAppState,
    val firstSeenAt: Long,
    val lastSeenAt: Long
)

enum class ApproveOutcome { APPROVED, ALREADY_APPROVED, NOT_FOUND, APPROVED_FULL }

data class ContactOutcome(val entry: RelayAppEntry, val createdPending: Boolean)

/**
 * Approval registry for apps that send debug events to the companion.
 * Keyed by package name plus signing certificate digest, so a re-signed app
 * is a new entry and needs approval again. Persisted as JSON in private
 * storage. Pure JVM logic for unit tests.
 */
internal class RelayRegistry(
    private val dir: File,
    private val maxPending: Int = MAX_PENDING,
    private val maxApproved: Int = MAX_APPROVED
) {
    private val entries = LinkedHashMap<String, RelayAppEntry>()
    private var loaded = false

    @Synchronized
    fun contact(
        packageName: String,
        appLabel: String,
        certDigest: String,
        now: Long
    ): ContactOutcome {
        ensureLoaded()
        val key = key(packageName, certDigest)
        val existing = entries[key]
        if (existing != null) {
            val updated = existing.copy(
                appLabel = appLabel.ifBlank { existing.appLabel },
                lastSeenAt = now
            )
            entries[key] = updated
            persist()
            return ContactOutcome(updated, createdPending = false)
        }
        // Cap pending entries so a flood of registrations cannot grow storage.
        while (entries.values.count { it.state == RelayAppState.PENDING } >= maxPending) {
            val oldest = entries.values
                .filter { it.state == RelayAppState.PENDING }
                .minByOrNull { it.firstSeenAt } ?: break
            entries.remove(key(oldest.packageName, oldest.certDigest))
        }
        val entry = RelayAppEntry(
            packageName = packageName,
            appLabel = appLabel.ifBlank { packageName },
            certDigest = certDigest,
            state = RelayAppState.PENDING,
            firstSeenAt = now,
            lastSeenAt = now
        )
        entries[key] = entry
        persist()
        return ContactOutcome(entry, createdPending = true)
    }

    @Synchronized
    fun approve(packageName: String, certDigest: String): ApproveOutcome {
        ensureLoaded()
        val key = key(packageName, certDigest)
        val entry = entries[key] ?: return ApproveOutcome.NOT_FOUND
        if (entry.state == RelayAppState.APPROVED) return ApproveOutcome.ALREADY_APPROVED
        if (entries.values.count { it.state == RelayAppState.APPROVED } >= maxApproved) {
            return ApproveOutcome.APPROVED_FULL
        }
        entries[key] = entry.copy(state = RelayAppState.APPROVED)
        persist()
        return ApproveOutcome.APPROVED
    }

    /** Revoke an approved app, or reject a pending one. Both land in REVOKED. */
    @Synchronized
    fun revoke(packageName: String, certDigest: String): Boolean {
        ensureLoaded()
        val key = key(packageName, certDigest)
        val entry = entries[key] ?: return false
        if (entry.state == RelayAppState.REVOKED) return true
        entries[key] = entry.copy(state = RelayAppState.REVOKED)
        persist()
        return true
    }

    @Synchronized
    fun find(packageName: String, certDigest: String): RelayAppEntry? {
        ensureLoaded()
        return entries[key(packageName, certDigest)]
    }

    @Synchronized
    fun entries(): List<RelayAppEntry> {
        ensureLoaded()
        return entries.values.sortedWith(
            compareBy({ stateOrder(it.state) }, { it.firstSeenAt })
        )
    }

    @Synchronized
    fun pendingCount(): Int {
        ensureLoaded()
        return entries.values.count { it.state == RelayAppState.PENDING }
    }

    @Synchronized
    fun approvedCount(): Int {
        ensureLoaded()
        return entries.values.count { it.state == RelayAppState.APPROVED }
    }

    private fun stateOrder(state: RelayAppState): Int = when (state) {
        RelayAppState.PENDING -> 0
        RelayAppState.APPROVED -> 1
        RelayAppState.REVOKED -> 2
    }

    private fun key(packageName: String, certDigest: String): String =
        packageName + "|" + certDigest.lowercase()

    private fun ensureLoaded() {
        if (loaded) return
        loaded = true
        val file = File(dir, FILE_NAME)
        if (!file.isFile) return
        try {
            val root = Json.parseToJsonElement(file.readText(Charsets.UTF_8)).jsonObject
            val list = root["entries"] as? JsonArray ?: return
            for (item in list) {
                val obj = item as? JsonObject ?: continue
                val packageName = obj["packageName"]?.jsonPrimitive?.contentOrNull ?: continue
                val certDigest = obj["certDigest"]?.jsonPrimitive?.contentOrNull ?: continue
                val state = when (obj["state"]?.jsonPrimitive?.contentOrNull) {
                    "approved" -> RelayAppState.APPROVED
                    "revoked" -> RelayAppState.REVOKED
                    else -> RelayAppState.PENDING
                }
                val entry = RelayAppEntry(
                    packageName = packageName,
                    appLabel = obj["appLabel"]?.jsonPrimitive?.contentOrNull ?: packageName,
                    certDigest = certDigest,
                    state = state,
                    firstSeenAt = obj["firstSeenAt"]?.jsonPrimitive?.longOrNull ?: 0L,
                    lastSeenAt = obj["lastSeenAt"]?.jsonPrimitive?.longOrNull ?: 0L
                )
                entries[key(packageName, certDigest)] = entry
            }
        } catch (_: Exception) {
            // A damaged registry file means every app asks for approval again.
            entries.clear()
        }
    }

    private fun persist() {
        dir.mkdirs()
        val root = buildJsonObject {
            put("entries", buildJsonArray {
                for (entry in entries.values) {
                    add(buildJsonObject {
                        put("packageName", entry.packageName)
                        put("appLabel", entry.appLabel)
                        put("certDigest", entry.certDigest)
                        put("state", entry.state.name.lowercase())
                        put("firstSeenAt", entry.firstSeenAt)
                        put("lastSeenAt", entry.lastSeenAt)
                    })
                }
            })
        }
        val target = File(dir, FILE_NAME)
        val temp = File(dir, FILE_NAME + ".tmp")
        temp.writeText(root.toString(), Charsets.UTF_8)
        if (!temp.renameTo(target)) {
            target.writeText(root.toString(), Charsets.UTF_8)
            temp.delete()
        }
    }

    companion object {
        const val MAX_PENDING = 20
        const val MAX_APPROVED = 50
        private const val FILE_NAME = "registry.json"
    }
}
