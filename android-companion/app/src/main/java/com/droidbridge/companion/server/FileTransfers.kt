package com.droidbridge.companion.server

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.jvm.javaio.copyTo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.File
import java.io.OutputStream
import java.util.UUID

@Serializable
internal data class TransferFile(val id: String, val name: String, val size: Long?)

internal fun safeFileName(raw: String): String {
    val name = raw.substringAfterLast('/').substringAfterLast('\\')
        .map { if (it.isISOControl() || it in "<>:\"|?*" || it in '\u202a'..'\u202e') '_' else it }
        .joinToString("").trim().trim('.')
    require(name.isNotBlank() && name.toByteArray().size <= 230) { "Invalid or overly long file name" }
    return name
}

internal class FileTransfers(private val context: Context) {
    @Volatile var progress: TransferProgress? = null
        private set
    fun startApk(name: String, size: Long?, token: String, job: String) =
        TransferProgress(name, size, false, token, job).also { progress = it }

    private val resolver = context.contentResolver
    private data class Offer(val file: TransferFile, val uri: Uri, val token: String)
    private val offers = linkedMapOf<String, Offer>()
    private val desktops = mutableMapOf<String, Long>()
    private fun prune() {
        val cutoff = SystemClock.elapsedRealtime() - 20000
        desktops.entries.removeIf { it.value < cutoff }
    }
    @Volatile var message = "Received files appear in Download/DroidBridge"
        private set

    @Synchronized fun list(token: String): List<TransferFile> {
        prune()
        desktops[token] = SystemClock.elapsedRealtime()
        return offers.values.filter { it.token == token }.map { it.file }
    }

    @Synchronized fun receiver(): String? {
        prune()
        return desktops.keys.singleOrNull()
    }
    @Synchronized fun count() = offers.size
    @Synchronized fun clear(reset: Boolean = false) {
        offers.clear()
        if (reset) { desktops.clear(); progress = null }
        message = "No files waiting"
    }

    suspend fun offer(uris: List<Uri>, token: String) = withContext(Dispatchers.IO) {
        val selected = uris.distinct().map { uri ->
            require(uri.scheme == "content")
            val id = UUID.randomUUID().toString()
            val item = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                check(it.moveToFirst())
                TransferFile(id, safeFileName(it.getString(0) ?: "file"), if (it.isNull(1)) null else it.getLong(1).takeIf { n -> n >= 0 })
            } ?: error("Cannot read file details")
            Offer(item, uri, token)
        }
        synchronized(this@FileTransfers) {
            if (progress?.state == "done") progress = null
            selected.forEach { offers[it.file.id] = it }
            message = "Click Save on the paired PC"
        }
    }

    @Synchronized fun acknowledge(token: String, id: String): Boolean {
        val offer = offers[id]?.takeIf { it.token == token } ?: return false
        offers.remove(id)
        progress?.takeIf { it.id == id && it.token == token }?.finish(true)
        message = "Saved in Downloads/DroidBridge on PC"
        return true
    }

    @Synchronized fun source(token: String, id: String): Uri? =
        offers[id]?.takeIf { it.token == token }?.uri

    fun send(token: String, id: String, output: OutputStream) {
        val offer = synchronized(this) { offers[id]?.takeIf { it.token == token } } ?: error("File no longer shared")
        val meter = TransferProgress(offer.file.name, offer.file.size, true, token, id)
        progress = meter
        try {
            checkNotNull(resolver.openInputStream(offer.uri)).use { it.copyTo(meter.count(output), 65536) }
            check(meter.size == null || meter.bytes == meter.size) { "File size changed" }
            meter.waiting()
        } catch (e: Throwable) {
            meter.finish(false)
            throw e
        }
    }

    suspend fun receive(token: String, id: String, raw: String, bytes: Long, channel: ByteReadChannel) = withContext(Dispatchers.IO) {
        val meter = TransferProgress(safeFileName(raw), bytes, false, token, id)
        progress = meter
        try {
            save(meter.name, bytes, channel, meter).also { meter.finish(true) }
        } catch (e: Throwable) {
            meter.finish(false)
            throw e
        }
    }

    private suspend fun save(name: String, bytes: Long, channel: ByteReadChannel, meter: TransferProgress): TransferFile {
        require(bytes >= 0)
        suspend fun write(out: OutputStream) {
            val copied = out.buffered(131072).use { channel.copyTo(meter.count(it)) }
            check(copied == bytes) { "Incomplete transfer" }
        }
        val folder = Environment.DIRECTORY_DOWNLOADS + "/DroidBridge"
        val saved = if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/")
                put(MediaStore.MediaColumns.MIME_TYPE, MimeTypeMap.getSingleton()
                    .getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
            try {
                write(checkNotNull(resolver.openOutputStream(uri)))
                val actual = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                } ?: name
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                check(resolver.update(uri, values, null, null) == 1)
                actual
            } catch (e: Throwable) {
                resolver.delete(uri, null, null)
                throw e
            }
        } else {
            check(context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
                "Allow storage access on the phone first"
            }
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DroidBridge")
            check(dir.isDirectory || dir.mkdirs())
            var file = File(dir, name)
            var n = 1
            while (!file.createNewFile()) {
                val suffix = if (file.extension.isEmpty()) "" else ".${file.extension}"
                file = File(dir, "${name.substringBeforeLast('.')} (${n++})$suffix")
            }
            try { write(file.outputStream()) } catch (e: Throwable) { file.delete(); throw e }
            MediaScannerConnection.scanFile(context, arrayOf(file.path), null, null)
            file.name
        }
        message = "Saved in $folder"
        return TransferFile("", saved, bytes)
    }
}
