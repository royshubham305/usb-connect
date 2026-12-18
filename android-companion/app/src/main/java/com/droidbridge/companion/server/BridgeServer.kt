package com.droidbridge.companion.server

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import com.droidbridge.companion.BuildConfig
import com.droidbridge.companion.install.ApkInstaller
import com.droidbridge.companion.install.ApkMeta
import com.droidbridge.companion.install.ApkStore
import com.droidbridge.companion.pairing.PairingManager
import com.droidbridge.companion.accessibility.BridgeAccessibilityService
import com.droidbridge.companion.screen.ScreenCapture
import com.droidbridge.companion.debug.DebugChannelException
import com.droidbridge.companion.debug.DebugChannelManager
import com.droidbridge.companion.debug.RelayHub
import com.droidbridge.companion.debug.DebugCrypto
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.ApplicationEngine
import io.ktor.server.engine.embeddedServer
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.plugins.cors.routing.CORS
import io.ktor.server.plugins.statuspages.StatusPages
import io.ktor.server.request.header
import io.ktor.server.request.receiveChannel
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondOutputStream
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.utils.io.jvm.javaio.copyTo
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

@Serializable
private data class ApkListResponse(val items: List<ApkMeta>, val ok: Boolean = true)

@Serializable
private data class ApkStatusResponse(val apk: ApkMeta, val ok: Boolean = true)

@Serializable
private data class ScreenStatusResponse(
    val running: Boolean,
    val hasFrame: Boolean,
    val width: Int,
    val height: Int,
    val seq: Long,
    val canRestart: Boolean,
    val mode: String = "mjpeg",
    val ok: Boolean = true
)

@Serializable
private data class RestartResponse(val ok: Boolean, val status: String, val mode: String)

@Serializable
private data class TapResponse(val ok: Boolean, val x: Float, val y: Float)

@Serializable
private data class KeyResponse(val ok: Boolean, val action: String)

@Serializable
data class StatusResponse(
    val ok: Boolean,
    val name: String,
    val device: String,
    val androidVersion: String,
    val sdkInt: Int,
    val serverVersion: String,
    val port: Int,
    val phoneProof: String,
    val pairingRequired: Boolean = true
)

@Serializable
data class PairConfirmRequest(val code: String, val clientName: String = "desktop")

@Serializable
data class PairConfirmResponse(
    val ok: Boolean,
    val token: String? = null,
    val expiresAt: Long? = null,
    val deviceName: String? = null,
    val error: String? = null
)

@Serializable
data class ErrorResponse(val ok: Boolean = false, val error: String)

@Serializable
data class UploadResponse(
    val ok: Boolean,
    val apkId: String,
    val name: String,
    val size: Long,
    val sha256: String
)

@Serializable
data class InstallRequest(val apkId: String)

@Serializable
data class InstallResponse(
    val ok: Boolean,
    val apkId: String,
    val sessionId: Int? = null,
    val status: String,
    val message: String? = null
)

@Serializable
data class TapRequest(val x: Float? = null, val y: Float? = null, val nx: Float? = null, val ny: Float? = null)

@Serializable
data class SwipeRequest(
    val x1: Float? = null, val y1: Float? = null,
    val x2: Float? = null, val y2: Float? = null,
    val nx1: Float? = null, val ny1: Float? = null,
    val nx2: Float? = null, val ny2: Float? = null,
    val durationMs: Long = 300
)

@Serializable
data class KeyRequest(val action: String)

@Serializable
data class TextRequest(val text: String)

class BridgeServer(
    private val context: Context,
    private val pairing: PairingManager,
    private val port: Int = 8765,
    private val onLog: (String) -> Unit
) {
    private var engine: ApplicationEngine? = null
    private val running = AtomicBoolean(false)
    val logs = CopyOnWriteArrayList<String>()
    internal val files = FileTransfers(context)
    val apkStore = ApkStore(context)
    private val launchRateLimiter = LaunchRateLimiter()
    private val debugChannel = DebugChannelManager(
        secretBytes = { pairing.secretBytesForDebug() },
        companionVersion = { BuildConfig.VERSION_NAME },
        relay = { RelayHub.core(context) }
    )

    fun closeDebugSessions() {
        debugChannel.closeAll()
    }

    fun isRunning(): Boolean = running.get()

    fun start() {
        if (running.get()) return
        val server = embeddedServer(CIO, port = port, host = "0.0.0.0") {
            module()
        }
        server.start(wait = false)
        engine = server
        running.set(true)
        log("Server started on 0.0.0.0:$port")
    }

    fun stop() {
        files.clear(reset = true)
        pairing.setup.close()
        debugChannel.closeAll()
        try {
            engine?.stop(1000, 2000)
        } catch (_: Exception) {
        } finally {
            engine = null
            running.set(false)
            log("Server stopped")
        }
    }

    private fun log(msg: String) {
        val line = "${java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())}  $msg"
        logs.add(0, line)
        while (logs.size > 200) logs.removeAt(logs.size - 1)
        onLog(line)
    }

    private fun resolvePoint(nx: Float?, ny: Float?, x: Float?, y: Float?): Pair<Float, Float>? {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as android.view.WindowManager
        val metrics = android.util.DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)
        val w = metrics.widthPixels.toFloat().coerceAtLeast(1f)
        val h = metrics.heightPixels.toFloat().coerceAtLeast(1f)
        return when {
            nx != null && ny != null -> (nx.coerceIn(0f, 1f) * w) to (ny.coerceIn(0f, 1f) * h)
            x != null && y != null -> x to y
            else -> null
        }
    }

    private suspend fun requireAuth(call: io.ktor.server.application.ApplicationCall): com.droidbridge.companion.pairing.Session? {
        val auth = call.request.header("Authorization") ?: ""
        val headerToken = auth.removePrefix("Bearer ").trim()
        val queryToken = call.request.queryParameters["token"]?.trim().orEmpty()
        val token = if (headerToken.isNotBlank()) headerToken else queryToken
        val session = pairing.validate(token)
        if (session == null) {
            call.respond(HttpStatusCode.Unauthorized, ErrorResponse(error = "Unauthorized: pair first"))
        }
        return session
    }

    /** Debug routes accept the bearer token in the header only, never in the address. */
    private suspend fun requireBearerHeader(
        call: io.ktor.server.application.ApplicationCall
    ): com.droidbridge.companion.pairing.Session? {
        val auth = call.request.header("Authorization") ?: ""
        val token = if (auth.startsWith("Bearer ")) auth.removePrefix("Bearer ").trim() else ""
        val session = pairing.validate(token)
        if (session == null) {
            call.respond(HttpStatusCode.Unauthorized, ErrorResponse(error = "Unauthorized: pair first"))
        }
        return session
    }

    private fun Application.module() {
        install(CORS) {
            anyHost()
            allowHeader("Authorization")
            allowHeader("Content-Type")
            allowHeader("X-Filename")
            allowHeader("X-Sha256")
            allowMethod(io.ktor.http.HttpMethod.Get)
            allowMethod(io.ktor.http.HttpMethod.Post)
            allowMethod(io.ktor.http.HttpMethod.Options)
        }
        install(ContentNegotiation) {
            json(Json {
                prettyPrint = false
                ignoreUnknownKeys = true
                encodeDefaults = true
            })
        }
        install(StatusPages) {
            exception<Throwable> { call, cause ->
                log("Error: ${cause.message}")
                call.respond(
                    HttpStatusCode.InternalServerError,
                    ErrorResponse(error = cause.message ?: "internal error")
                )
            }
        }
        routing {
            get("/status") {
                call.respond(
                    StatusResponse(
                        ok = true,
                        name = "DroidBridge Companion",
                        device = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
                        androidVersion = Build.VERSION.RELEASE ?: "unknown",
                        sdkInt = Build.VERSION.SDK_INT,
                        serverVersion = BuildConfig.VERSION_NAME,
                        port = port,
                        phoneProof = pairing.phoneProof(),
                        pairingRequired = true
                    )
                )
            }

            post("/pair/setup/start") {
                val encoded = call.receiveText()
                val challenge = runCatching { pairing.setup.start(encoded) }.getOrNull()
                if (challenge == null) {
                    call.respond(HttpStatusCode.Conflict, ErrorResponse(error = "Open Set up automatic pairing on the phone and try again."))
                } else {
                    call.respond(mapOf("id" to challenge.id, "encrypted" to challenge.encrypted))
                }
            }

            post("/pair/setup/result") {
                val encrypted = pairing.setup.result(call.receiveText())
                if (encrypted == null) {
                    call.respond(HttpStatusCode.Gone, ErrorResponse(error = "Setup cancelled or expired. Start again on the phone."))
                } else {
                    call.respond(mapOf("encrypted" to encrypted))
                }
            }

            post("/pair/confirm") {
                val raw = call.receiveText()
                val body = runCatching { Json.decodeFromString<PairConfirmRequest>(raw) }.getOrElse {
                    PairConfirmRequest(code = raw.trim().trim('"'))
                }
                val session = pairing.confirm(body.code, body.clientName)
                if (session == null) {
                    log("Pairing FAILED from ${call.request.local.remoteHost}")
                    call.respond(
                        HttpStatusCode.Unauthorized,
                        PairConfirmResponse(ok = false, error = "Invalid, expired or already used code. Try the next code.")
                    )
                } else {
                    log("Paired client '${session.clientName}' (${call.request.local.remoteHost})")
                    call.respond(
                        PairConfirmResponse(
                            ok = true,
                            token = session.token,
                            expiresAt = session.expiresAt,
                            deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
                        )
                    )
                }
            }

            post("/debug/handshake/start") {
                val session = requireBearerHeader(call) ?: return@post
                val raw = call.receiveText()
                if (raw.toByteArray(Charsets.UTF_8).size > 16 * 1024) {
                    call.respond(HttpStatusCode.PayloadTooLarge, ErrorResponse(error = "Debug handshake is too large."))
                    return@post
                }
                try {
                    val body = Json.parseToJsonElement(raw).jsonObject
                    val clientName = body["clientName"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    if (clientName != session.clientName) {
                        throw DebugChannelException("Debug client does not match the paired client.")
                    }
                    val started = debugChannel.start(
                        clientName = clientName,
                        version = body["version"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        clientPublicKey = body["publicKey"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        clientNonceBase64 = body["nonce"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    )
                    val response = buildJsonObject {
                        put("ok", true)
                        put("version", DebugCrypto.VERSION)
                        put("sessionId", started.sessionId)
                        put("publicKey", started.publicKey)
                        put("nonce", started.nonce)
                        put("proof", started.proof)
                        put("expiresAt", started.expiresAt)
                    }
                    call.respondText(response.toString(), ContentType.Application.Json)
                } catch (error: DebugChannelException) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = error.message ?: "Debug handshake was rejected."))
                } catch (_: Exception) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Debug handshake was rejected."))
                }
            }

            post("/debug/handshake/finish") {
                val session = requireBearerHeader(call) ?: return@post
                val raw = call.receiveText()
                if (raw.toByteArray(Charsets.UTF_8).size > 16 * 1024) {
                    call.respond(HttpStatusCode.PayloadTooLarge, ErrorResponse(error = "Debug handshake is too large."))
                    return@post
                }
                try {
                    val body = Json.parseToJsonElement(raw).jsonObject
                    val sessionId = body["sessionId"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    val expiresAt = debugChannel.finish(
                        sessionId = sessionId,
                        clientName = session.clientName,
                        proof = body["proof"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    )
                    log("Debug session opened for ${session.clientName}")
                    val response = buildJsonObject {
                        put("ok", true)
                        put("sessionId", sessionId)
                        put("expiresAt", expiresAt)
                    }
                    call.respondText(response.toString(), ContentType.Application.Json)
                } catch (error: DebugChannelException) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = error.message ?: "Debug handshake was rejected."))
                } catch (_: Exception) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Debug handshake was rejected."))
                }
            }

            post("/debug/request") {
                val session = requireBearerHeader(call) ?: return@post
                val raw = call.receiveText()
                if (raw.toByteArray(Charsets.UTF_8).size > DebugChannelManager.MAX_FRAME_BYTES) {
                    val sessionId = Regex("\"sessionId\"\\s*:\\s*\"([^\"]+)\"")
                        .find(raw)?.groupValues?.getOrNull(1)
                    if (!sessionId.isNullOrBlank()) debugChannel.closeSession(sessionId)
                    call.respond(HttpStatusCode.PayloadTooLarge, ErrorResponse(error = "Debug frame is too large."))
                    return@post
                }
                try {
                    val body = Json.parseToJsonElement(raw).jsonObject
                    val sessionId = body["sessionId"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    val version = body["version"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    if (version != DebugCrypto.VERSION) {
                        debugChannel.closeSession(sessionId)
                        throw DebugChannelException("Unsupported debug protocol version.")
                    }
                    val sequence = body["sequence"]?.jsonPrimitive?.longOrNull
                        ?: throw DebugChannelException("Debug frame was rejected.")
                    val frame = debugChannel.request(
                        sessionId = sessionId,
                        clientName = session.clientName,
                        sequence = sequence,
                        ciphertextBase64 = body["ciphertext"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    )
                    val response = buildJsonObject {
                        put("version", DebugCrypto.VERSION)
                        put("sessionId", frame.sessionId)
                        put("sequence", frame.sequence)
                        put("ciphertext", frame.ciphertext)
                    }
                    call.respondText(response.toString(), ContentType.Application.Json)
                } catch (error: DebugChannelException) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = error.message ?: "Debug frame was rejected."))
                } catch (_: Exception) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Debug frame was rejected."))
                }
            }

            get("/device/info") {
                val auth = call.request.header("Authorization") ?: ""
                val token = auth.removePrefix("Bearer ").trim()
                val session = pairing.validate(token)
                if (session == null) {
                    call.respond(HttpStatusCode.Unauthorized, ErrorResponse(error = "Unauthorized: pair first"))
                    return@get
                }
                call.respond(DeviceInfoProvider.collect(this@BridgeServer.context, BuildConfig.VERSION_NAME))
            }

            get("/files") {
                val session = requireAuth(call) ?: return@get
                call.respond(files.list(session.token))
            }

            get("/files/progress") {
                val session = requireAuth(call) ?: return@get
                val meter = files.progress?.takeIf { it.token == session.token && it.id == call.request.queryParameters["id"] }
                call.respond(mapOf("bytes" to (meter?.bytes ?: 0L)))
            }

            post("/files/upload") {
                val session = requireAuth(call) ?: return@post
                val name = call.request.queryParameters["name"].orEmpty()
                val bytes = call.request.header("Content-Length")?.toLongOrNull()
                    ?: return@post call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Missing file length"))
                val result = files.receive(session.token, call.request.queryParameters["id"].orEmpty(), name, bytes, call.receiveChannel())
                log("File received: " + result.name)
                call.respond(result)
            }

            get("/files/download") {
                val session = requireAuth(call) ?: return@get
                val id = call.request.queryParameters["id"].orEmpty()
                files.source(session.token, id)
                    ?: return@get call.respond(HttpStatusCode.NotFound, ErrorResponse(error = "File no longer shared"))
                call.response.headers.append("Cache-Control", "no-store")
                call.respondOutputStream(ContentType.Application.OctetStream) {
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { files.send(session.token, id, this@respondOutputStream) }
                }
            }

            post("/files/received") {
                val session = requireAuth(call) ?: return@post
                call.respond(mapOf("ok" to files.acknowledge(session.token, call.request.queryParameters["id"].orEmpty())))
            }

            post("/apk/upload") {
                val session = requireAuth(call) ?: return@post
                val name = call.request.queryParameters["name"]
                    ?: call.request.header("X-Filename")
                    ?: "upload.apk"
                val expectedSha = (call.request.queryParameters["sha256"] ?: call.request.header("X-Sha256"))
                    ?.trim()?.lowercase()
                val (meta, file) = apkStore.create(name)
                val meter = files.startApk(name, call.request.header("Content-Length")?.toLongOrNull(),
                    session.token, call.request.queryParameters["job"].orEmpty())
                val actualSha = try {
                    val channel = call.receiveChannel()
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        file.outputStream().buffered(65536).use { channel.copyTo(meter.count(it)) }
                        check(meter.size == null || meter.bytes == meter.size) { "Incomplete APK" }
                        ApkStore.sha256Hex(file)
                    }
                } catch (e: Throwable) {
                    meter.finish(false)
                    file.delete()
                    throw e
                }
                val size = file.length()
                if (expectedSha != null && expectedSha.isNotBlank() && expectedSha != actualSha) {
                    try { file.delete() } catch (_: Exception) {}
                    meter.finish(false)
                    log("APK upload SHA mismatch from ${session.clientName} ($name)")
                    call.respond(
                        HttpStatusCode.BadRequest,
                        ErrorResponse(error = "SHA-256 mismatch. expected=$expectedSha actual=$actualSha")
                    )
                    return@post
                }
                val saved = meta.copy(sha256 = actualSha, size = size)
                apkStore.commit(saved)
                meter.finish(true)
                log("APK received: ${saved.name} (${saved.size} bytes) from ${session.clientName}")
                call.respond(
                    UploadResponse(
                        ok = true,
                        apkId = saved.apkId,
                        name = saved.name,
                        size = saved.size,
                        sha256 = saved.sha256
                    )
                )
            }

            get("/apk/list") {
                val session = requireAuth(call) ?: return@get
                log("GET /apk/list (${session.clientName})")
                call.respond(ApkListResponse(apkStore.list()))
            }

            post("/apk/install") {
                val session = requireAuth(call) ?: return@post
                val raw = call.receiveText()
                val body = runCatching { Json.decodeFromString<InstallRequest>(raw) }.getOrElse {
                    InstallRequest(apkId = raw.trim().trim('"'))
                }
                val meta = apkStore.get(body.apkId)
                if (meta == null) {
                    call.respond(HttpStatusCode.NotFound, ErrorResponse(error = "Unknown apkId: ${body.apkId}"))
                    return@post
                }
                val file = File(meta.path)
                if (!file.exists()) {
                    call.respond(HttpStatusCode.NotFound, ErrorResponse(error = "APK file missing on device"))
                    return@post
                }
                try {
                    val sessionId = ApkInstaller.install(this@BridgeServer.context, file)
                    meta.lastInstallSessionId = sessionId
                    meta.lastInstallStatus = "started"
                    meta.lastInstallMessage = "Install session created; confirm on device"
                    log("Install started for ${meta.name} (session=$sessionId) by ${session.clientName}")
                    call.respond(
                        InstallResponse(
                            ok = true,
                            apkId = meta.apkId,
                            sessionId = sessionId,
                            status = "started",
                            message = "Install session created. Confirm installation on the phone."
                        )
                    )
                } catch (e: Exception) {
                    meta.lastInstallStatus = "error"
                    meta.lastInstallMessage = e.message
                    log("Install FAILED for ${meta.name}: ${e.message}")
                    call.respond(
                        HttpStatusCode.InternalServerError,
                        InstallResponse(
                            ok = false,
                            apkId = meta.apkId,
                            status = "error",
                            message = e.message ?: "install failed"
                        )
                    )
                }
            }

            get("/apk/status") {
                val session = requireAuth(call) ?: return@get
                val apkId = call.request.queryParameters["apkId"]
                if (apkId.isNullOrBlank()) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "apkId is required"))
                    return@get
                }
                val meta = apkStore.get(apkId)
                if (meta == null) {
                    call.respond(HttpStatusCode.NotFound, ErrorResponse(error = "Unknown apkId: $apkId"))
                    return@get
                }
                log("GET /apk/status $apkId (${session.clientName}) -> ${meta.lastInstallStatus}")
                call.respond(ApkStatusResponse(meta))
            }

            // Launch the launcher activity of one installed package for a
            // paired client. Bearer header only, like the debug routes.
            // Launcher intent only: no arbitrary component, no deep link,
            // no force stop, clear or uninstall in this stage.
            post("/app/launch") {
                val session = requireBearerHeader(call) ?: return@post
                val raw = call.receiveText()
                if (raw.toByteArray(Charsets.UTF_8).size > 4 * 1024) {
                    call.respond(HttpStatusCode.PayloadTooLarge, ErrorResponse(error = "Launch request is too large."))
                    return@post
                }
                val packageName = runCatching {
                    Json.decodeFromString<AppLaunchRequest>(raw).packageName
                }.getOrNull()
                if (!isValidLaunchPackageName(packageName)) {
                    call.respond(
                        HttpStatusCode.BadRequest,
                        ErrorResponse(error = "Invalid package name. Provide a package name like com.example.app.")
                    )
                    return@post
                }
                val validPackageName = packageName!!
                val clientKey = session.clientName + "@" + call.request.local.remoteHost
                if (!launchRateLimiter.tryAcquire(clientKey, System.currentTimeMillis())) {
                    call.respond(
                        HttpStatusCode.TooManyRequests,
                        ErrorResponse(error = "Too many launch requests. Wait a minute and try again.")
                    )
                    return@post
                }
                val launchIntent = this@BridgeServer.context.packageManager
                    .getLaunchIntentForPackage(validPackageName)
                if (launchIntent == null) {
                    call.respond(
                        HttpStatusCode.NotFound,
                        ErrorResponse(
                            error = "No launcher activity found for package $validPackageName. " +
                                "It may not be installed, or it has no launcher screen."
                        )
                    )
                    return@post
                }
                // Marker first, so events from this launch land after it
                // and an old crash never counts as a new one.
                val marker = RelayHub.core(this@BridgeServer.context)
                    .store.stats().newestReceiveSequence
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                val launchedAt = System.currentTimeMillis()
                try {
                    this@BridgeServer.context.startActivity(launchIntent)
                } catch (_: ActivityNotFoundException) {
                    call.respond(
                        HttpStatusCode.NotFound,
                        ErrorResponse(
                            error = "No launcher activity found for package $validPackageName. " +
                                "It may not be installed, or it has no launcher screen."
                        )
                    )
                    return@post
                } catch (e: Exception) {
                    log("Launch FAILED for $validPackageName: ${e.message}")
                    call.respond(
                        HttpStatusCode.InternalServerError,
                        ErrorResponse(error = "Could not launch package $validPackageName: ${e.message ?: "unknown error"}")
                    )
                    return@post
                }
                log("Launched $validPackageName by ${session.clientName} (marker $marker)")
                call.respond(
                    AppLaunchResponse(
                        ok = true,
                        launched = true,
                        packageName = validPackageName,
                        launchedAt = launchedAt,
                        newestReceiveSequence = marker
                    )
                )
            }

            get("/screen") {
                val session = requireAuth(call) ?: return@get
                val frame = ScreenCapture.getLatestFrame()
                if (!ScreenCapture.isRunning()) {
                    call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Screen capture not running. Tap 'Start screen share' on the phone and grant permission."))
                    return@get
                }
                if (frame == null) {
                    call.respond(HttpStatusCode.Conflict, ErrorResponse(error = "No frame available yet. Wait a moment and retry."))
                    return@get
                }
                call.response.headers.append("Cache-Control", "no-store")
                call.response.headers.append("X-Frame-Width", ScreenCapture.width.toString())
                call.response.headers.append("X-Frame-Height", ScreenCapture.height.toString())
                call.respondBytes(frame, ContentType.Image.JPEG)
            }

            get("/screen/status") {
                val session = requireAuth(call) ?: return@get
                val (seq, _) = ScreenCapture.getFrameWithSeq()
                call.respond(
                    ScreenStatusResponse(
                        running = ScreenCapture.isRunning(),
                        hasFrame = ScreenCapture.getLatestFrame() != null,
                        width = ScreenCapture.width,
                        height = ScreenCapture.height,
                        seq = seq,
                        canRestart = com.droidbridge.companion.screen.ScreenCaptureService.hasConsent()
                    )
                )
            }

            post("/screen/restart") {
                val session = requireAuth(call) ?: return@post
                runCatching { call.receiveText() } // drain body if any
                val ok = com.droidbridge.companion.screen.ScreenCaptureService.restart(this@BridgeServer.context)
                if (!ok) {
                    call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Cannot restart screen capture. Open the phone app and tap 'Start screen share' once to grant permission."))
                    return@post
                }
                log("Screen capture restart requested (${session.clientName})")
                call.respond(RestartResponse(true, "restarting", "mjpeg"))
            }

            // Continuous MJPEG stream for smoother live view (Phase 3).
            get("/screen/stream") {
                val session = requireAuth(call) ?: return@get
                if (!ScreenCapture.isRunning()) {
                    call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Screen capture not running. Tap 'Start screen share' on the phone and grant permission."))
                    return@get
                }
                log("Screen stream started (${session.clientName})")
                call.response.headers.append("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                call.response.headers.append("Pragma", "no-cache")
                call.response.headers.append("Connection", "close")
                call.respondOutputStream(ContentType.parse("multipart/x-mixed-replace; boundary=frame")) {
                    var lastSeq = -1L
                    try {
                        while (true) {
                            if (!ScreenCapture.isRunning() || pairing.validate(session.token) == null) break
                            val (seq, frame) = ScreenCapture.getFrameWithSeq()
                            if (frame != null && seq != lastSeq) {
                                lastSeq = seq
                                write("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.size}\r\n\r\n".toByteArray())
                                write(frame)
                                write("\r\n".toByteArray())
                                flush()
                            }
                            try {
                                Thread.sleep(66) // ~15fps max push rate
                            } catch (_: InterruptedException) {
                                break
                            }
                        }
                    } catch (_: Exception) {
                        // Client disconnected or stream stopped.
                    } finally {
                        log("Screen stream ended (${session.clientName})")
                    }
                }
            }


            get("/input/status") {
                val session = requireAuth(call) ?: return@get
                call.respond(mapOf("ok" to true, "accessibilityEnabled" to BridgeAccessibilityService.isEnabled()))
            }

            post("/input/tap") {
                val session = requireAuth(call) ?: return@post
                val body = runCatching { Json.decodeFromString<TapRequest>(call.receiveText()) }.getOrElse { TapRequest() }
                val svc = BridgeAccessibilityService.instance
                    ?: return@post call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Accessibility service not enabled. Enable DroidBridge in Android Accessibility settings."))
                val point = resolvePoint(body.nx, body.ny, body.x, body.y)
                    ?: return@post call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Provide nx,ny (0..1) or x,y coordinates. Start screen share for normalized coords."))
                val ok = svc.tap(point.first, point.second)
                log("Tap (${point.first.toInt()},${point.second.toInt()}) by ${session.clientName} ok=$ok")
                call.respond(TapResponse(ok, point.first, point.second))
            }

            post("/input/swipe") {
                val session = requireAuth(call) ?: return@post
                val body = runCatching { Json.decodeFromString<SwipeRequest>(call.receiveText()) }.getOrElse { SwipeRequest() }
                val svc = BridgeAccessibilityService.instance
                    ?: return@post call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Accessibility service not enabled. Enable DroidBridge in Android Accessibility settings."))
                val p1 = resolvePoint(body.nx1, body.ny1, body.x1, body.y1)
                val p2 = resolvePoint(body.nx2, body.ny2, body.x2, body.y2)
                if (p1 == null || p2 == null) {
                    return@post call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Provide nx1,ny1,nx2,ny2 (0..1) or absolute coordinates."))
                }
                val ok = svc.swipe(p1.first, p1.second, p2.first, p2.second, body.durationMs)
                log("Swipe (${p1.first.toInt()},${p1.second.toInt()})->(${p2.first.toInt()},${p2.second.toInt()}) by ${session.clientName} ok=$ok")
                call.respond(mapOf("ok" to ok))
            }

            post("/input/key") {
                val session = requireAuth(call) ?: return@post
                val body = runCatching { Json.decodeFromString<KeyRequest>(call.receiveText()) }.getOrElse { KeyRequest(action = "") }
                val svc = BridgeAccessibilityService.instance
                    ?: return@post call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Accessibility service not enabled. Enable DroidBridge in Android Accessibility settings."))
                val ok = svc.globalActionByName(body.action)
                log("Key ${body.action} by ${session.clientName} ok=$ok")
                if (!ok) return@post call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Unsupported or failed action: ${body.action}"))
                call.respond(KeyResponse(true, body.action))
            }

            post("/input/text") {
                val session = requireAuth(call) ?: return@post
                val body = runCatching { Json.decodeFromString<TextRequest>(call.receiveText()) }.getOrElse { TextRequest(text = "") }
                val svc = BridgeAccessibilityService.instance
                    ?: return@post call.respond(HttpStatusCode.ServiceUnavailable, ErrorResponse(error = "Accessibility service not enabled. Enable DroidBridge in Android Accessibility settings."))
                val ok = svc.inputText(body.text)
                log("Text input (${body.text.length} chars) by ${session.clientName} ok=$ok")
                if (!ok) return@post call.respond(HttpStatusCode.BadRequest, ErrorResponse(error = "Could not set text. Focus an editable field on the phone first."))
                call.respond(mapOf("ok" to true))
            }

            get("/ping") {
                call.respondText("pong", ContentType.Text.Plain)
            }
        }
    }
}


