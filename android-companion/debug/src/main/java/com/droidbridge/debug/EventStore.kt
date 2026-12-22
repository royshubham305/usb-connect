package com.droidbridge.debug

import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/**
 * Bounded file store for debug events.
 * One JSON file per event, written to a temporary name and then renamed.
 * Pure Java file logic so unit tests run on the JVM without Android.
 */
internal class EventStore(
    private val dir: File,
    private val maxBytes: Long = DEFAULT_MAX_BYTES,
    private val maxEventBytes: Int = DEFAULT_MAX_EVENT_BYTES
) {
    private val lock = ReentrantLock()
    private var nextSequence: Long = 1
    private var dropped: Long = 0
    private var stateLoaded = false

    /** What the file name says about one event, so bounds need no file reads. */
    private class Entry(val file: File, val sequence: Long, val type: String, val eventId: String) {
        val bytes: Long = file.length()
    }

    private val index = ArrayList<Entry>() // sequence order
    private var indexBytes: Long = 0

    fun droppedCount(): Long {
        lock.lock()
        try {
            ensureState()
            return dropped
        } finally {
            lock.unlock()
        }
    }

    /** Normal write path. Returns the stored event with its sequence filled in. */
    fun write(event: DebugEvent): DebugEvent {
        lock.lock()
        try {
            return writeLocked(event)
        } finally {
            lock.unlock()
        }
    }

    /**
     * Crash write path. Waits only a short bounded time for the lock.
     * If the lock is busy, writes the crash file directly with a time based
     * name so the report is not lost while the process is dying.
     */
    fun writeCrash(event: DebugEvent): DebugEvent {
        if (lock.tryLock(200, TimeUnit.MILLISECONDS)) {
            try {
                return writeLocked(event)
            } finally {
                lock.unlock()
            }
        }
        val direct = truncate(event.copy(sequence = event.timestamp))
        dir.mkdirs()
        val target = File(dir, fileName(direct))
        writeAtomically(target, direct.toJson())
        return direct
    }

    fun list(): List<DebugEvent> {
        lock.lock()
        try {
            ensureState()
            return readAllLocked()
        } finally {
            lock.unlock()
        }
    }

    /** IDs of every stored event, without reading the files. */
    fun ids(): Set<String> {
        lock.lock()
        try {
            ensureState()
            return index.mapTo(HashSet()) { it.eventId }
        } finally {
            lock.unlock()
        }
    }

    /** Oldest events not in [deliveredIds]. Reads only the files it returns. */
    fun undelivered(deliveredIds: Set<String>, limit: Int): List<DebugEvent> {
        lock.lock()
        try {
            ensureState()
            return index.asSequence()
                .filter { it.eventId !in deliveredIds }
                .mapNotNull { readEvent(it.file) }
                .take(limit)
                .toList()
        } finally {
            lock.unlock()
        }
    }

    /** Marks crash events from earlier sessions as recovered. Returns count changed. */
    fun markRecovered(currentSessionId: String): Int {
        lock.lock()
        try {
            ensureState()
            var changed = 0
            for (position in index.indices) {
                val entry = index[position]
                if (entry.type != DebugEvent.TYPE_CRASH) continue
                val event = readEvent(entry.file) ?: continue
                if (event.sessionId != currentSessionId && !event.recovered) {
                    writeAtomically(entry.file, event.copy(recovered = true).toJson())
                    val updated = Entry(entry.file, entry.sequence, entry.type, entry.eventId)
                    index[position] = updated
                    indexBytes += updated.bytes - entry.bytes
                    changed++
                }
            }
            return changed
        } finally {
            lock.unlock()
        }
    }

    private fun writeLocked(event: DebugEvent): DebugEvent {
        ensureState()
        val stored = truncate(event.copy(sequence = nextSequence))
        nextSequence++
        persistState()
        dir.mkdirs()
        val file = File(dir, fileName(stored))
        writeAtomically(file, stored.toJson())
        addToIndex(Entry(file, stored.sequence, stored.type, stored.eventId))
        enforceBound(keepEventId = stored.eventId)
        return stored
    }

    private fun enforceBound(keepEventId: String) {
        while (indexBytes > maxBytes) {
            // The index is in sequence order, so the first match is the oldest.
            val victim = index
                .filter { it.eventId != keepEventId }
                .minByOrNull { dropRank(it.type) } ?: return
            if (!victim.file.delete() && victim.file.exists()) return
            index.remove(victim)
            indexBytes -= victim.bytes
            dropped++
            persistState()
        }
    }

    private fun addToIndex(entry: Entry) {
        index.add(entry)
        indexBytes += entry.bytes
    }

    /** Reads sequence, type and event ID back from [fileName]. */
    private fun entryOf(file: File): Entry? {
        val name = file.name.removeSuffix(".json")
        val first = name.indexOf('_')
        val last = name.lastIndexOf('_')
        if (first <= 0 || last <= first) return null
        val sequence = name.substring(0, first).toLongOrNull() ?: return null
        return Entry(file, sequence, name.substring(first + 1, last), name.substring(last + 1))
    }

    internal fun truncate(event: DebugEvent): DebugEvent {
        if (event.toJson().toByteArray(Charsets.UTF_8).size <= maxEventBytes) return event
        var payload = LinkedHashMap(event.payload)
        payload.remove("recentLogs")
        var current = event.copy(payload = payload)
        if (fits(current)) return current
        for (key in listOf("stackTrace", "message")) {
            val value = payload[key]?.toString() ?: continue
            var keep = value.length
            while (keep > 0) {
                keep = (keep * 3) / 4
                payload[key] = value.take(keep) + TRUNCATION_MARKER
                current = event.copy(payload = LinkedHashMap(payload))
                if (fits(current)) return current
            }
            payload[key] = TRUNCATION_MARKER
            current = event.copy(payload = LinkedHashMap(payload))
            if (fits(current)) return current
        }
        payload = LinkedHashMap()
        payload["message"] = TRUNCATION_MARKER
        return event.copy(payload = payload)
    }

    private fun fits(event: DebugEvent): Boolean =
        event.toJson().toByteArray(Charsets.UTF_8).size <= maxEventBytes

    private fun readAllLocked(): List<DebugEvent> =
        index.mapNotNull { readEvent(it.file) }

    private fun eventFiles(): List<File> {
        if (!dir.isDirectory) return emptyList()
        return dir.listFiles { file ->
            file.isFile && file.name.endsWith(".json") && file.name != STATE_FILE
        }?.toList().orEmpty()
    }

    private fun readEvent(file: File): DebugEvent? =
        try {
            DebugEvent.fromJson(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            null
        }

    private fun fileName(event: DebugEvent): String {
        val seq = event.sequence.toString().padStart(12, '0')
        val safeType = event.type.filter { it.isLetterOrDigit() || it == '_' }
        return seq + "_" + safeType + "_" + event.eventId + ".json"
    }

    private fun ensureState() {
        if (stateLoaded) return
        stateLoaded = true
        val stateFile = File(dir, STATE_FILE)
        if (stateFile.isFile) {
            try {
                val root = Json.parse(stateFile.readText(Charsets.UTF_8)) as? Map<*, *>
                nextSequence = (root?.get("nextSequence") as? Number)?.toLong() ?: 1L
                dropped = (root?.get("droppedCount") as? Number)?.toLong() ?: 0L
            } catch (_: Exception) {
                nextSequence = 1
                dropped = 0
            }
        }
        if (nextSequence < 1) nextSequence = 1
        eventFiles().mapNotNull { entryOf(it) }.sortedBy { it.sequence }.forEach { addToIndex(it) }
        // Never reuse a sequence that already exists on disk.
        val maxExisting = index.lastOrNull()?.sequence ?: 0L
        if (nextSequence <= maxExisting) nextSequence = maxExisting + 1
    }

    private fun persistState() {
        dir.mkdirs()
        val state = LinkedHashMap<String, Any?>()
        state["nextSequence"] = nextSequence
        state["droppedCount"] = dropped
        writeAtomically(File(dir, STATE_FILE), Json.write(state))
    }

    private fun writeAtomically(target: File, text: String) {
        target.parentFile?.mkdirs()
        val temp = File(target.parentFile, target.name + ".tmp")
        temp.writeText(text, Charsets.UTF_8)
        if (!temp.renameTo(target)) {
            // Rename can fail across some file systems. Fall back to copy then delete.
            target.writeText(text, Charsets.UTF_8)
            temp.delete()
        }
    }

    companion object {
        /**
         * Drop order when the store fills. Lower drops first.
         * Perf samples and frame summaries go first, then logs, hello and
         * lifecycle context, then handled errors, then freeze and network
         * records, and crashes are kept longest.
         */
        internal fun dropRank(type: String): Int = when (type) {
            DebugEvent.TYPE_PERF_SAMPLE, DebugEvent.TYPE_FRAME -> 0
            DebugEvent.TYPE_LOG, DebugEvent.TYPE_HELLO, DebugEvent.TYPE_LIFECYCLE -> 1
            DebugEvent.TYPE_HANDLED_ERROR -> 2
            DebugEvent.TYPE_FREEZE, DebugEvent.TYPE_NETWORK -> 3
            DebugEvent.TYPE_CRASH -> 4
            else -> 2
        }

        const val DEFAULT_MAX_BYTES: Long = 10L * 1024L * 1024L
        const val DEFAULT_MAX_EVENT_BYTES: Int = 64 * 1024
        const val TRUNCATION_MARKER: String = " [truncated by DroidBridge]"
        private const val STATE_FILE = "state.json"
    }
}
