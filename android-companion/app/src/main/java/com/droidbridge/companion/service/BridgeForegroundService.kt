package com.droidbridge.companion.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.droidbridge.companion.MainActivity
import com.droidbridge.companion.R
import com.droidbridge.companion.install.ApkInstaller
import com.droidbridge.companion.pairing.PairingManager
import com.droidbridge.companion.pairing.newSecret
import com.droidbridge.companion.server.BridgeServer
import com.droidbridge.companion.server.DeviceInfoProvider
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

class BridgeForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "droidbridge_server"
        const val NOTIF_ID = 1001
        const val ACTION_START = "com.droidbridge.action.START"
        const val ACTION_STOP = "com.droidbridge.action.STOP"
        const val EXTRA_PORT = "port"
        const val DEFAULT_PORT = 8765

        private val _running = MutableStateFlow(false)
        val running: StateFlow<Boolean> = _running

        private val _addressText = MutableStateFlow("Address: -")
        val addressText: StateFlow<String> = _addressText

        private val _logLines = MutableStateFlow<List<String>>(emptyList())
        val logLines: StateFlow<List<String>> = _logLines

        private val _lastPairedClient = MutableStateFlow<String?>(null)
        val lastPairedClient: StateFlow<String?> = _lastPairedClient

        lateinit var pairingManager: PairingManager
            private set

        private fun prefs(context: Context) = context.getSharedPreferences("pairing", MODE_PRIVATE)

        @Synchronized
        fun setupKey(context: Context): String {
            val store = prefs(context)
            return store.getString("secret", null) ?: newSecret().also {
                check(store.edit().putString("secret", it).commit())
            }
        }

        @Synchronized
        fun resetPairing(context: Context): Boolean {
            val secret = newSecret()
            val save = { prefs(context).edit().clear().putString("secret", secret).commit() }
            val ok = if (::pairingManager.isInitialized) pairingManager.reset(secret, save) else save()
            if (ok) {
                server?.files?.clear(reset = true)
                server?.closeDebugSessions()
                _lastPairedClient.value = null
            }
            return ok
        }

        private fun initPairing(context: Context) {
            if (::pairingManager.isInitialized) return
            val store = prefs(context)
            pairingManager = PairingManager(setupKey(context), store.getLong("used", -1L)) {
                store.edit().putLong("used", it).commit()
            }
        }

        var server: BridgeServer? = null
            private set

        private val _lastApkStatus = MutableStateFlow<String>("Last APK: none")
        val lastApkStatus: StateFlow<String> = _lastApkStatus

        fun updateApkStatus(text: String) {
            _lastApkStatus.value = text
        }

        fun start(context: Context, port: Int = DEFAULT_PORT) {
            val intent = Intent(context, BridgeForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_PORT, port)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context, BridgeForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }

    }

    override fun onBind(intent: Intent?): IBinder? = null

    private var installReceiver: BroadcastReceiver? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        initPairing(applicationContext)
        installReceiver = ApkInstaller.registerResultReceiver(this) { sessionId, status, message ->
            val statusStr = ApkInstaller.statusToString(status)
            val text = "Install result: $statusStr${if (!message.isNullOrBlank()) " ($message)" else ""} [session $sessionId]"
            appendLog(text)
            _lastApkStatus.value = text
            // Update stored meta if we can find it.
            server?.apkStore?.list()?.firstOrNull { it.lastInstallSessionId == sessionId }?.let {
                it.lastInstallStatus = statusStr
                it.lastInstallMessage = message
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopServer()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                val port = intent?.getIntExtra(EXTRA_PORT, DEFAULT_PORT) ?: DEFAULT_PORT
                startForeground(NOTIF_ID, buildNotification(port))
                startServer(port)
                return START_STICKY
            }
        }
    }

    private fun startServer(port: Int) {
        if (server?.isRunning() == true) {
            refreshAddress(port)
            return
        }
        val srv = BridgeServer(
            context = applicationContext,
            pairing = pairingManager,
            port = port,
            onLog = { line ->
                appendLogRaw(line)
                _lastPairedClient.value = pairingManager.lastPairedClient
                refreshAddress(port)
            }
        )
        try {
            srv.start()
            server = srv
            _running.value = true
            refreshAddress(port)
            appendLog("Listening for desktop on hotspot network (port $port)")
        } catch (e: Exception) {
            appendLog("Failed to start server: ${e.message}")
            _running.value = false
        }
        updateNotification()
    }

    private fun stopServer() {
        try {
            server?.stop()
        } catch (_: Exception) {
        }
        server = null
        _running.value = false
        _addressText.value = "Address: -"
        appendLog("Server stopped by user")
    }

    private fun refreshAddress(port: Int) {
        val ips = DeviceInfoProvider.listLocalAddresses()
        val best = DeviceInfoProvider.bestHotspotAddress()
        _addressText.value = if (ips.isEmpty()) {
            "Address: (no network) - will listen on 0.0.0.0:$port"
        } else {
            val lines = ips.joinToString("\n") { "http://$it:$port" }
            val hint = if (best != null) "Preferred: http://$best:$port\n" else ""
            hint + lines
        }
    }

    private fun appendLog(msg: String) {
        val line = "${java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())}  $msg"
        appendLogRaw(line)
    }

    private fun appendLogRaw(line: String) {
        val next = listOf(line) + _logLines.value
        _logLines.value = if (next.size > 200) next.take(200) else next
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.notification_channel_desc)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(port: Int): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val addr = DeviceInfoProvider.bestHotspotAddress() ?: DeviceInfoProvider.listLocalAddresses().firstOrNull() ?: "0.0.0.0"
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText("http://$addr:$port")
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentIntent(pending)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification(DEFAULT_PORT))
    }

    override fun onDestroy() {
        try {
            installReceiver?.let { unregisterReceiver(it) }
        } catch (_: Exception) {
        }
        installReceiver = null
        stopServer()
        super.onDestroy()
    }
}
