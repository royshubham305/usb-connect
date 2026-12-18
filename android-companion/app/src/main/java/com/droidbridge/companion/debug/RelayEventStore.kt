package com.droidbridge.companion.debug

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class StoredRelayEvent(
    val receiveSequence: Long,
    val packageName: String,
    val type: String,
    val eventId: String,
    val receivedAt: Long,
    val eventJson: String
)

data class RelayPackageStats(
    val eventCount: Int,
    val crashCount: Int,
    val freezeCount: Int,
    val networkFailureCount: Int,
    val lastReceivedAt: Long
)

data class RelayStoreStats(
    val storedCount: Int,
    val droppedCount: Long,
    val rejectedCount: Long,
    val crashCount: Int,
    val freezeCount: Int,
    val networkFailureCount: Int,
    val newestReceiveSequence: Long,
    val perPackage: Map<String, RelayPackageStats>
)

data class RelaySubmitOutcome(
    val acceptedIds: List<String>,
    val duplicateIds: List<String>,
    val rejectedIds: List<String>,
    val rejectedCount: Int
)

/**
 * Companion side store for relayed debug events.
 * One encrypted file per event under a folder per package. AES 256 GCM with
 * a key supplied by the caller, Android Keystore on the phone and a plain
 * key in unit tests. Bounds drop perf samples and frame summaries
 * first, then logs, hello and lifecycle events, then handled errors,
 * then freezes and network events, crashes last. Every drop and every
 * malformed event is counted.
 */
internal class RelayEventStore(
    private val dir: File,
    private val keyProvider: () -> SecretKey,
    private val maxTotalBytes: Long = MAX_TOTAL_BYTES,
    private val maxPerAppBytes: Long = MAX_PER_APP_BYTES,
    private val now: () -> Long = System::currentTimeMillis
) {
    private data class Meta(
        val receiveSequence: Long,
        val packageName: String,
        val type: String,
        val eventId: String,
        val receivedAt: Long,
        val file: File,
        val sizeBytes: Long,
        // NETWORK events only. Read from the payload once, at submit time
        // or at load after a restart, so stats never decrypts per call.
        val networkFailure: Boolean = false
    )

    private val metas = LinkedHashMap<String, Meta>() // eventId to meta
    private var loaded = false
    private var nextReceiveSequence: Long = 1
    private var droppedCount: Long = 0
    private var rejectedCount: Long = 0

    @Synchronized
    fun submit(callerPackage: String, eventJsonList: List<String>): RelaySubmitOutcome {
        ensureLoaded()
        val accepted = mutableListOf<String>()
        val duplicates = mutableListOf<String>()
        val rejectedIds = mutableListOf<String>()
        var rejected = 0
        for (eventJson in eventJsonList) {
            val parsed = validate(eventJson, callerPackage, now())
            if (parsed == null) {
                rejected++
                rejectedCount++
                extractEventId(eventJson)?.let { rejectedIds.add(it) }
                continue
            }
            if (metas.containsKey(parsed.eventId)) {
                duplicates.add(parsed.eventId)
                continue
            }
            val sequence = nextReceiveSequence++
            val receivedAt = now()
            val folder = File(dir, folderName(callerPackage))
            folder.mkdirs()
            val file = File(folder, fileName(sequence, parsed.type, receivedAt, parsed.eventId))
            val encrypted = encrypt(eventJson.toByteArray(Charsets.UTF_8), callerPackage)
            writeAtomically(file, encrypted)
            metas[parsed.eventId] = Meta(
                receiveSequence = sequence,
                packageName = callerPackage,
                type = parsed.type,
                eventId = parsed.eventId,
                receivedAt = receivedAt,
                file = file,
                sizeBytes = encrypted.size.toLong(),
                networkFailure = parsed.networkFailure
            )
            accepted.add(parsed.eventId)
        }
        persistState()
        enforceBounds()
        return RelaySubmitOutcome(accepted, duplicates, rejectedIds, rejected)
    }

    /** Count a whole batch refused before per event validation. */
    @Synchronized
    fun recordRejected(count: Int) {
        ensureLoaded()
        if (count <= 0) return
        rejectedCount += count
        persistState()
    }

    @Synchronized
    fun list(
        afterSequence: Long,
        limit: Int,
        packageName: String? = null,
        type: String? = null
    ): List<StoredRelayEvent> {
        ensureLoaded()
        return metas.values
            .filter { it.receiveSequence > afterSequence }
            .filter { packageName == null || it.packageName == packageName }
            .filter { type == null || it.type == type }
            .sortedBy { it.receiveSequence }
            .take(limit.coerceAtLeast(0))
            .mapNotNull { readEvent(it) }
    }

    @Synchronized
    fun getById(eventId: String): StoredRelayEvent? {
        ensureLoaded()
        val meta = metas[eventId] ?: return null
        return readEvent(meta)
    }

    @Synchronized
    fun latestCrash(packageName: String? = null): StoredRelayEvent? =
        latestOfType(TYPE_CRASH, packageName)

    @Synchronized
    fun latestFreeze(packageName: String? = null): StoredRelayEvent? =
        latestOfType(TYPE_FREEZE, packageName)

    private fun latestOfType(type: String, packageName: String?): StoredRelayEvent? {
        ensureLoaded()
        val meta = metas.values
            .filter { it.type == type }
            .filter { packageName == null || it.packageName == packageName }
            .maxByOrNull { it.receiveSequence } ?: return null
        return readEvent(meta)
    }

    /**
     * The newest [count] PERF_SAMPLE events, oldest of the window first
     * so the last entry is the latest sample. Count is capped at
     * [MAX_PERF_SUMMARY_SAMPLES] here as well as in the channel.
     */
    @Synchronized
    fun perfSamples(packageName: String? = null, count: Int): List<StoredRelayEvent> {
        ensureLoaded()
        val wanted = count.coerceIn(0, MAX_PERF_SUMMARY_SAMPLES)
        if (wanted == 0) return emptyList()
        val newestFirst = metas.values
            .filter { it.type == TYPE_PERF_SAMPLE }
            .filter { packageName == null || it.packageName == packageName }
            .sortedByDescending { it.receiveSequence }
        val picked = mutableListOf<StoredRelayEvent>()
        for (meta in newestFirst) {
            if (picked.size >= wanted) break
            readEvent(meta)?.let { picked.add(it) }
        }
        return picked.reversed()
    }

    @Synchronized
    fun stats(): RelayStoreStats {
        ensureLoaded()
        val perPackage = metas.values.groupBy { it.packageName }.mapValues { (_, list) ->
            RelayPackageStats(
                eventCount = list.size,
                crashCount = list.count { it.type == TYPE_CRASH },
                freezeCount = list.count { it.type == TYPE_FREEZE },
                networkFailureCount = list.count { it.networkFailure },
                lastReceivedAt = list.maxOf { it.receivedAt }
            )
        }
        return RelayStoreStats(
            storedCount = metas.size,
            droppedCount = droppedCount,
            rejectedCount = rejectedCount,
            crashCount = metas.values.count { it.type == TYPE_CRASH },
            freezeCount = metas.values.count { it.type == TYPE_FREEZE },
            networkFailureCount = metas.values.count { it.networkFailure },
            newestReceiveSequence = metas.values.maxOfOrNull { it.receiveSequence } ?: 0L,
            perPackage = perPackage
        )
    }

    /** Delete every stored event. Sequence and counters keep rising. */
    @Synchronized
    fun clear(): Int {
        ensureLoaded()
        val count = metas.size
        for (meta in metas.values) {
            try {
                meta.file.delete()
            } catch (_: Exception) {
            }
        }
        metas.clear()
        persistState()
        return count
    }

    private fun enforceBounds() {
        while (true) {
            val total = metas.values.sumOf { it.sizeBytes }
            val overApp = metas.values.groupBy { it.packageName }
                .entries.firstOrNull { (_, list) ->
                    list.sumOf { it.sizeBytes } > maxPerAppBytes
                }?.key
            if (total <= maxTotalBytes && overApp == null) return
            val candidates = if (overApp != null) {
                metas.values.filter { it.packageName == overApp }
            } else {
                metas.values.toList()
            }
            val victim = candidates.sortedWith(
                compareBy({ dropRank(it.type) }, { it.receiveSequence })
            ).firstOrNull() ?: return
            metas.remove(victim.eventId)
            try {
                victim.file.delete()
            } catch (_: Exception) {
            }
            droppedCount++
            persistState()
        }
    }

    // Lower drops first. Perf samples and frame summaries are the most
    // replaceable, crashes are kept longest. Lifecycle events sit with
    // logs and hello, small context that is cheap to lose.
    private fun dropRank(type: String): Int = when (type) {
        TYPE_PERF_SAMPLE, TYPE_FRAME -> 0
        TYPE_LOG, TYPE_HELLO, TYPE_LIFECYCLE -> 1
        TYPE_HANDLED_ERROR -> 2
        TYPE_FREEZE, TYPE_NETWORK -> 3
        TYPE_CRASH -> 4
        else -> 2
    }

    private fun readEvent(meta: Meta): StoredRelayEvent? {
        val plain = try {
            decrypt(meta.file.readBytes(), meta.packageName)
        } catch (_: Exception) {
            return null
        }
        return StoredRelayEvent(
            receiveSequence = meta.receiveSequence,
            packageName = meta.packageName,
            type = meta.type,
            eventId = meta.eventId,
            receivedAt = meta.receivedAt,
            eventJson = plain.toString(Charsets.UTF_8)
        )
    }

    private fun encrypt(plain: ByteArray, packageName: String): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
        cipher.updateAAD(packageName.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv ?: ByteArray(IV_BYTES).also { SecureRandom().nextBytes(it) }
        return iv + cipher.doFinal(plain)
    }

    private fun decrypt(stored: ByteArray, packageName: String): ByteArray {
        require(stored.size > IV_BYTES) { "Stored event is too short" }
        val iv = stored.copyOfRange(0, IV_BYTES)
        val cipherText = stored.copyOfRange(IV_BYTES, stored.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(packageName.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(cipherText)
    }

    private fun ensureLoaded() {
        if (loaded) return
        loaded = true
        dir.mkdirs()
        val stateFile = File(dir, STATE_FILE)
        if (stateFile.isFile) {
            try {
                val root = Json.parseToJsonElement(stateFile.readText(Charsets.UTF_8)).jsonObject
                nextReceiveSequence = root["nextReceiveSequence"]?.jsonPrimitive?.longOrNull ?: 1L
                droppedCount = root["droppedCount"]?.jsonPrimitive?.longOrNull ?: 0L
                rejectedCount = root["rejectedCount"]?.jsonPrimitive?.longOrNull ?: 0L
            } catch (_: Exception) {
                nextReceiveSequence = 1
                droppedCount = 0
                rejectedCount = 0
            }
        }
        val folders = dir.listFiles { file -> file.isDirectory }?.toList().orEmpty()
        for (folder in folders) {
            val files = folder.listFiles { file ->
                file.isFile && file.name.endsWith(".bin")
            }?.toList().orEmpty()
            for (file in files) {
                val meta = parseFileName(folder.name, file) ?: continue
                metas[meta.eventId] = meta
            }
        }
        // The file name carries the type but not the payload, so network
        // failure flags are read back from the stored events once here.
        for (meta in metas.values.filter { it.type == TYPE_NETWORK }) {
            val failure = readEvent(meta)?.let {
                NetworkFailure.isFailureEvent(it.eventJson)
            } ?: false
            if (failure) metas[meta.eventId] = meta.copy(networkFailure = true)
        }
        val maxExisting = metas.values.maxOfOrNull { it.receiveSequence } ?: 0L
        if (nextReceiveSequence <= maxExisting) nextReceiveSequence = maxExisting + 1
        if (nextReceiveSequence < 1) nextReceiveSequence = 1
    }

    private fun persistState() {
        dir.mkdirs()
        val root = buildJsonObject {
            put("nextReceiveSequence", nextReceiveSequence)
            put("droppedCount", droppedCount)
            put("rejectedCount", rejectedCount)
        }
        val target = File(dir, STATE_FILE)
        val temp = File(dir, STATE_FILE + ".tmp")
        temp.writeText(root.toString(), Charsets.UTF_8)
        if (!temp.renameTo(target)) {
            target.writeText(root.toString(), Charsets.UTF_8)
            temp.delete()
        }
    }

    private fun writeAtomically(target: File, bytes: ByteArray) {
        target.parentFile?.mkdirs()
        val temp = File(target.parentFile, target.name + ".tmp")
        temp.writeBytes(bytes)
        if (!temp.renameTo(target)) {
            target.writeBytes(bytes)
            temp.delete()
        }
    }

    private fun folderName(packageName: String): String =
        packageName.map { ch ->
            if (ch.isLetterOrDigit() || ch == '.' || ch == '_') ch else '_'
        }.joinToString("")

    private fun fileName(sequence: Long, type: String, receivedAt: Long, eventId: String): String =
        sequence.toString().padStart(12, '0') + "-" + type + "-" + receivedAt + "-" + eventId + ".bin"

    private fun parseFileName(folder: String, file: File): Meta? {
        val parts = file.name.removeSuffix(".bin").split("-", limit = 4)
        if (parts.size < 4) return null
        val sequence = parts[0].toLongOrNull() ?: return null
        val receivedAt = parts[2].toLongOrNull() ?: return null
        val eventId = parts[3]
        if (eventId.isBlank()) return null
        return Meta(
            receiveSequence = sequence,
            packageName = folder,
            type = parts[1],
            eventId = eventId,
            receivedAt = receivedAt,
            file = file,
            sizeBytes = file.length()
        )
    }

    internal data class ParsedEvent(
        val eventId: String,
        val type: String,
        val networkFailure: Boolean = false
    )

    companion object {
        const val MAX_TOTAL_BYTES: Long = 25L * 1024L * 1024L
        const val MAX_PER_APP_BYTES: Long = 10L * 1024L * 1024L
        const val MAX_EVENT_BYTES: Int = 64 * 1024
        const val PROTOCOL = "DBDP"
        const val PROTOCOL_VERSION = "1.0"
        const val TYPE_HELLO = "HELLO"
        const val TYPE_LOG = "LOG"
        const val TYPE_CRASH = "CRASH"
        const val TYPE_HANDLED_ERROR = "HANDLED_ERROR"
        const val TYPE_PERF_SAMPLE = "PERF_SAMPLE"
        const val TYPE_FREEZE = "FREEZE"
        const val TYPE_FRAME = "FRAME"
        const val TYPE_LIFECYCLE = "LIFECYCLE"
        const val TYPE_NETWORK = "NETWORK"
        val EVENT_TYPES = setOf(
            TYPE_HELLO, TYPE_LOG, TYPE_CRASH, TYPE_HANDLED_ERROR,
            TYPE_PERF_SAMPLE, TYPE_FREEZE, TYPE_FRAME, TYPE_LIFECYCLE,
            TYPE_NETWORK
        )
        const val MAX_PERF_SUMMARY_SAMPLES: Int = 240

        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
        private const val STATE_FILE = "store_state.json"
        private const val EARLIEST_TIMESTAMP = 1577836800000L // 1 Jan 2020 UTC
        private const val FUTURE_TOLERANCE_MS = 7L * 24L * 60L * 60L * 1000L

        /** Returns the parsed identity of a valid event, or null when malformed. */
        internal fun validate(
            eventJson: String,
            callerPackage: String,
            now: Long
        ): ParsedEvent? {
            if (eventJson.toByteArray(Charsets.UTF_8).size > MAX_EVENT_BYTES) return null
            val root = try {
                Json.parseToJsonElement(eventJson).jsonObject
            } catch (_: Exception) {
                return null
            }
            if (root["protocol"]?.jsonPrimitive?.contentOrNull != PROTOCOL) return null
            if (root["version"]?.jsonPrimitive?.contentOrNull != PROTOCOL_VERSION) return null
            val type = root["type"]?.jsonPrimitive?.contentOrNull ?: return null
            if (type !in EVENT_TYPES) return null
            if (root["package"]?.jsonPrimitive?.contentOrNull != callerPackage) return null
            val eventId = root["event_id"]?.jsonPrimitive?.contentOrNull ?: return null
            if (!isSafeEventId(eventId)) return null
            val sessionId = root["session_id"]?.jsonPrimitive?.contentOrNull ?: return null
            if (sessionId.isBlank() || sessionId.length > 128) return null
            val timestamp = root["timestamp"]?.jsonPrimitive?.longOrNull ?: return null
            if (timestamp < EARLIEST_TIMESTAMP) return null
            if (timestamp > now + FUTURE_TOLERANCE_MS) return null
            val networkFailure = type == TYPE_NETWORK &&
                NetworkFailure.isFailure((root["payload"] as? JsonObject) ?: root)
            return ParsedEvent(eventId, type, networkFailure)
        }

        internal fun extractEventId(eventJson: String): String? = try {
            val root = Json.parseToJsonElement(eventJson).jsonObject
            root["event_id"]?.jsonPrimitive?.contentOrNull?.takeIf { isSafeEventId(it) }
        } catch (_: Exception) {
            null
        }

        private fun isSafeEventId(eventId: String): Boolean {
            if (eventId.isBlank() || eventId.length > 128) return false
            if (eventId == "." || eventId == "..") return false
            return eventId.all { it.isLetterOrDigit() || it == '.' || it == '_' || it == '-' }
        }
    }
}
