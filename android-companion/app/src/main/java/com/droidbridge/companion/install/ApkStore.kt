package com.droidbridge.companion.install

import android.content.Context
import kotlinx.serialization.Serializable
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

@Serializable
data class ApkMeta(
    val apkId: String,
    val name: String,
    val sha256: String,
    val size: Long,
    val path: String,
    val receivedAt: Long = System.currentTimeMillis(),
    var lastInstallStatus: String? = null,
    var lastInstallMessage: String? = null,
    var lastInstallSessionId: Int? = null
)

class ApkStore(private val context: Context) {
    private val metas = ConcurrentHashMap<String, ApkMeta>()

    init {
        // Uploads are only tracked in memory, so files from an earlier server
        // run can never be installed again.
        dir().listFiles()?.forEach { it.delete() }
    }

    fun dir(): File {
        val d = File(context.filesDir, "apks")
        if (!d.exists()) d.mkdirs()
        return d
    }

    fun create(name: String): Pair<ApkMeta, File> {
        val safeName = sanitize(name)
        val id = UUID.randomUUID().toString()
        val file = File(dir(), "$id-$safeName")
        val meta = ApkMeta(apkId = id, name = safeName, sha256 = "", size = 0, path = file.absolutePath)
        return meta to file
    }

    fun commit(meta: ApkMeta) {
        metas[meta.apkId] = meta
        for (old in staleApks(metas.values)) {
            metas.remove(old.apkId)
            File(old.path).delete()
        }
    }

    fun get(id: String): ApkMeta? = metas[id]

    fun list(): List<ApkMeta> = metas.values.sortedByDescending { it.receivedAt }

    private fun sanitize(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\').ifBlank { "upload.apk" }
        return base.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80)
    }

    companion object {
        const val KEEP_NEWEST = 3

        /** Everything except the newest uploads, which can still be installed. */
        internal fun staleApks(items: Collection<ApkMeta>, keep: Int = KEEP_NEWEST): List<ApkMeta> =
            items.sortedByDescending { it.receivedAt }.drop(keep)

        fun sha256Hex(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(8192)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
