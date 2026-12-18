package com.droidbridge.companion

import android.Manifest
import java.util.Locale
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import android.app.AlertDialog
import android.view.WindowManager
import android.widget.Toast
import com.droidbridge.companion.pairing.STEP_MS
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.droidbridge.companion.databinding.ActivityMainBinding
import com.droidbridge.companion.debug.ApproveOutcome
import com.droidbridge.companion.debug.RelayAppEntry
import com.droidbridge.companion.debug.RelayAppState
import com.droidbridge.companion.debug.RelayHub
import com.google.android.material.button.MaterialButton
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import com.droidbridge.companion.screen.ScreenCapture
import com.droidbridge.companion.screen.ScreenCaptureService
import com.droidbridge.companion.service.BridgeForegroundService
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private lateinit var binding: ActivityMainBinding

    private fun formatBytes(value: Long): String {
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var amount = value.toDouble()
        var unit = 0
        while (amount >= 1000 && unit < units.lastIndex) { amount /= 1000; unit++ }
        return if (unit == 0) "$value B" else String.format(Locale.getDefault(), "%.1f %s", amount, units[unit])
    }

    private var debugSignature: String = ""

    private var fileRecipient: String? = null
    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val token = fileRecipient
        fileRecipient = null
        if (uris.isEmpty()) return@registerForActivityResult
        val files = BridgeForegroundService.server?.files
        if (files == null || token == null || BridgeForegroundService.pairingManager.validate(token) == null) {
            Toast.makeText(this, "Reconnect the PC and select files again", Toast.LENGTH_LONG).show()
            return@registerForActivityResult
        }
        lifecycleScope.launch {
            try { files.offer(uris, token) }
            catch (e: Exception) {
                Toast.makeText(this@MainActivity, e.message ?: "Cannot share files", Toast.LENGTH_LONG).show()
            }
        }
    }
    private val allowStorage = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it) binding.allowStorage.visibility = android.view.View.GONE
    }

    private val notifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* start regardless; service still runs, notif may be hidden on 13+ if denied */ }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            ScreenCaptureService.start(this, result.resultCode, result.data!!)
            binding.screenStatusText.text = "Starting screen share…"
        } else {
            binding.screenStatusText.text = "Screen sharing: permission denied"
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        binding.detailsButton.setOnClickListener {
            binding.details.isVisible = !binding.details.isVisible
            binding.detailsButton.text = if (binding.details.isVisible) "Hide details" else "Connection details and activity"
            if (binding.details.isVisible) binding.root.post { binding.root.smoothScrollTo(0, binding.detailsButton.top) }
        }

        binding.sendFiles.setOnClickListener {
            fileRecipient = BridgeForegroundService.server?.files?.receiver()
            if (fileRecipient == null) {
                Toast.makeText(this, "Keep one paired Windows app open. If you closed another PC, wait 20 seconds.", Toast.LENGTH_LONG).show()
            } else pickFiles.launch(arrayOf("*/*"))
        }
        binding.clearFiles.setOnClickListener { BridgeForegroundService.server?.files?.clear() }
        if (Build.VERSION.SDK_INT < 29 && ContextCompat.checkSelfPermission(this,
                Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            binding.allowStorage.visibility = android.view.View.VISIBLE
            binding.allowStorage.setOnClickListener { allowStorage.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE) }
        }
        binding.startButton.setOnClickListener {
            ensureNotificationPermission()
            BridgeForegroundService.start(this)
        }
        binding.stopButton.setOnClickListener {
            BridgeForegroundService.stop(this)
        }
        binding.refreshCodeButton.isEnabled = false
        binding.refreshCodeButton.setOnClickListener {
            val setup = BridgeForegroundService.pairingManager.setup
            setup.open()
            var approved = false
            var shown: String? = null
            val dialog = AlertDialog.Builder(this)
                .setTitle("Automatic pairing")
                .setMessage("Click Enable auto-pair on Windows.")
                .setPositiveButton("Approve") { _, _ ->
                    approved = setup.approve(shown.orEmpty(), BridgeForegroundService.setupKey(this))
                    val message = if (approved) "Approved. Check Windows to finish." else "Setup expired. Try again."
                    Toast.makeText(this, message, Toast.LENGTH_LONG).show()
                }
                .setNegativeButton("Cancel", null)
                .setNeutralButton("Revoke access") { _, _ ->
                    AlertDialog.Builder(this)
                        .setMessage("Disconnect all clients and replace the setup key?")
                        .setNegativeButton("Cancel", null)
                        .setPositiveButton("Revoke") { _, _ ->
                            val ok = BridgeForegroundService.resetPairing(this)
                            Toast.makeText(this, if (ok) "Access revoked" else "Could not reset key", Toast.LENGTH_LONG).show()
                        }.show()
                }.create()
            dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            dialog.setOnDismissListener { if (!approved) setup.close() }
            dialog.show()
            val approve = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            approve.isEnabled = false
            lifecycleScope.launch {
                try {
                    while (dialog.isShowing && setup.active()) {
                        val digits = setup.code()
                        if (digits != null && shown == null) {
                            shown = digits
                            dialog.setMessage("Match this code on Windows\n\n" + digits.chunked(3).joinToString(" ") +
                                "\n\nApprove only if both codes match. This PC will be able to control your phone.")
                            approve.isEnabled = true
                        }
                        delay(250)
                    }
                } finally {
                    if (dialog.isShowing) dialog.dismiss()
                }
            }
        }
        binding.startScreenButton.setOnClickListener {
            ensureNotificationPermission()
            val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            screenCaptureLauncher.launch(mgr.createScreenCaptureIntent())
        }
        binding.stopScreenButton.setOnClickListener {
            ScreenCaptureService.stop(this)
            binding.screenStatusText.text = "Share your phone screen with the paired PC."
        }
        binding.clearDebugEventsButton.setOnClickListener {
            AlertDialog.Builder(this)
                .setTitle("Clear stored events")
                .setMessage("Delete every stored debug event from this phone? Approvals stay as they are.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Clear") { _, _ ->
                    lifecycleScope.launch {
                        withContext(Dispatchers.IO) {
                            try {
                                RelayHub.core(this@MainActivity).store.clear()
                            } catch (_: Exception) {
                            }
                        }
                        refreshDebugSection(force = true)
                    }
                }
                .show()
        }
        refreshDebugSection(force = true)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch {
                    BridgeForegroundService.running.collect { running ->
                        binding.statusText.text = if (running) "●  Online" else "Offline"
                        binding.statusText.setTextColor(android.graphics.Color.parseColor(if (running) "#097255" else "#805037"))
                        binding.startButton.isVisible = !running
                        binding.stopButton.isVisible = running
                        binding.sendFiles.isEnabled = running
                        if (!running && binding.details.isVisible) binding.detailsButton.text = "Hide details"
                        binding.startButton.isEnabled = !running
                        binding.stopButton.isEnabled = running
                        binding.refreshCodeButton.isEnabled = running
                    }
                }
                launch {
                    while (true) {
                        val now = System.currentTimeMillis()
                        binding.pairingCodeText.text = if (BridgeForegroundService.running.value) {
                            val code = BridgeForegroundService.pairingManager.availableCode(now) ?: "Used"
                            val left = (STEP_MS - now % STEP_MS + 999) / 1000
                            binding.countdown.text = "$left s"
                            code.chunked(3).joinToString(" ")
                        } else { binding.countdown.text = ""; "—" }
                        delay(500)
                    }
                }
                launch {
                    BridgeForegroundService.addressText.collect { addr ->
                        binding.addressText.text = addr
                    }
                }
                launch {
                    BridgeForegroundService.lastPairedClient.collect { name ->
                        binding.pairedClientText.text = name?.let { "Last paired with $it" } ?: "Connect your PC to this phone’s hotspot."
                    }
                }
                launch {
                    BridgeForegroundService.lastApkStatus.collect { status ->
                        binding.lastApkText.text = status
                    }
                }
                launch {
                    while (true) {
                        refreshDebugSection()
                        delay(2000)
                    }
                }
                launch {
                    BridgeForegroundService.logLines.collect { lines ->
                        binding.logText.text = if (lines.isEmpty()) "No events yet." else lines.joinToString("\n")
                    }
                }
                launch {
                    while (true) {
                        val files = BridgeForegroundService.server?.files
                        val waiting = files?.count() ?: 0
                        binding.filesStatus.text = (files?.message ?: "Start the server to transfer files") +
                            if (waiting > 0) " • $waiting waiting" else ""
                        binding.clearFiles.visibility = if (waiting > 0 && files?.progress?.state != "active") android.view.View.VISIBLE else android.view.View.GONE
                        val meter = files?.progress
                        binding.transferPanel.isVisible = meter != null
                        if (meter != null) {
                            val percent = meter.percent
                            val state = when (meter.state) {
                                "done" -> if (meter.sending) "Sent" else "Received"
                                "failed" -> "Interrupted"
                                "waiting" -> "Saving on PC"
                                "unconfirmed" -> "Check PC for file"
                                else -> if (meter.sending) "Sending" else "Receiving"
                            }
                            binding.fileName.text = "$state  ·  " + meter.name
                            binding.progress.isIndeterminate = percent == null && meter.state == "active"
                            if (percent != null && binding.progress.progress != percent)
                                binding.progress.setProgressCompat(percent, percent > binding.progress.progress)
                            val bytes = formatBytes(meter.bytes)
                            val total = meter.size?.let { " of " + formatBytes(it) }.orEmpty()
                            binding.bytesText.text = (percent?.let { "$it%   ·   " } ?: "") + bytes + total
                            if (meter.state == "active") binding.filesStatus.text = if (meter.sending) "Phone to PC" else "PC to phone"
                            if (meter.state == "failed") binding.filesStatus.text = "Transfer interrupted. Try again."
                            if (meter.state == "done" && waiting == 0) binding.filesStatus.text = if (meter.sending) "Saved on PC" else "Saved on phone"
                        }
                        val running = ScreenCapture.isRunning()
                        binding.startScreenButton.isVisible = !running
                        binding.stopScreenButton.isVisible = running
                        val fresh = ScreenCapture.hasFreshFrame()
                        binding.screenStatusText.text = when {
                            running && fresh -> "Live (${ScreenCapture.width}x${ScreenCapture.height})"
                            running -> "Screen sharing: starting..."
                            else -> "Share your phone screen with the paired PC."
                        }
                        delay(if (meter?.state == "active") 220 else 700)
                    }
                }
            }
        }

        // Auto-start on first open for convenience.
        if (!BridgeForegroundService.running.value) {
            ensureNotificationPermission()
            BridgeForegroundService.start(this)
        }
    }

    override fun onResume() {
        super.onResume()
        if (::binding.isInitialized) refreshDebugSection(force = true)
    }

    private fun refreshDebugSection(force: Boolean = false) {
        val core = try {
            RelayHub.core(this)
        } catch (_: Exception) {
            binding.debugTotalsText.text = "Debug storage is not available right now."
            return
        }
        val entries = try {
            core.registry.entries()
        } catch (_: Exception) {
            emptyList()
        }
        val stats = try {
            core.store.stats()
        } catch (_: Exception) {
            null
        }
        val signature = entries.toString() + "|" + stats.toString()
        if (!force && signature == debugSignature) return
        debugSignature = signature
        binding.debugTotalsText.text = if (stats == null) {
            "Stored events could not be read."
        } else {
            "Stored events: " + stats.storedCount +
                ". Dropped by limit: " + stats.droppedCount + "."
        }
        val container = binding.debugAppsContainer
        container.removeAllViews()
        if (entries.isEmpty()) {
            container.addView(debugBodyText(
                "No app has connected yet. An app using the DroidBridge debug SDK " +
                    "will appear here and wait for your approval. Events can include " +
                    "log text from the app."
            ))
            return
        }
        for (entry in entries) {
            container.addView(debugAppRow(entry, stats?.perPackage?.get(entry.packageName)))
        }
    }

    private fun debugAppRow(
        entry: RelayAppEntry,
        packageStats: com.droidbridge.companion.debug.RelayPackageStats?
    ): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            setPadding(0, 18, 0, 6)
        }
        row.addView(TextView(this).apply {
            text = entry.appLabel
            textSize = 16f
            setTextColor(android.graphics.Color.parseColor("#12203D"))
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        row.addView(debugBodyText(entry.packageName))
        when (entry.state) {
            RelayAppState.PENDING -> {
                row.addView(debugBodyText(
                    "Waiting for approval. Events can include log text from this app."
                ))
                row.addView(debugButtonRow(
                    "Approve" to { approveDebugApp(entry) },
                    "Reject" to { revokeDebugApp(entry) }
                ))
            }
            RelayAppState.APPROVED -> {
                val count = packageStats?.eventCount ?: 0
                val crashes = packageStats?.crashCount ?: 0
                val last = packageStats?.lastReceivedAt?.takeIf { it > 0 }
                val lastText = if (last == null) {
                    "No events yet."
                } else {
                    "Last event " + SimpleDateFormat("d MMM HH:mm", Locale.US)
                        .format(Date(last)) + "."
                }
                row.addView(debugBodyText(
                    "Approved. Events: " + count + ". Crashes: " + crashes + ". " + lastText
                ))
                row.addView(debugButtonRow(
                    "Revoke" to { revokeDebugApp(entry) }
                ))
            }
            RelayAppState.REVOKED -> {
                row.addView(debugBodyText(
                    "Revoked. This app cannot send events until you approve it again."
                ))
                row.addView(debugButtonRow(
                    "Approve" to { approveDebugApp(entry) }
                ))
            }
        }
        return row
    }

    private fun debugBodyText(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 14f
        setTextColor(android.graphics.Color.parseColor("#52627C"))
        setPadding(0, 6, 0, 0)
    }

    private fun debugButtonRow(vararg actions: Pair<String, () -> Unit>): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }
        for ((label, action) in actions) {
            row.addView(MaterialButton(this).apply {
                text = label
                layoutParams = LinearLayout.LayoutParams(
                    0,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    1f
                )
                setOnClickListener { action() }
            })
        }
        return row
    }

    private fun approveDebugApp(entry: RelayAppEntry) {
        lifecycleScope.launch {
            val outcome = withContext(Dispatchers.IO) {
                try {
                    RelayHub.core(this@MainActivity).registry
                        .approve(entry.packageName, entry.certDigest)
                } catch (_: Exception) {
                    ApproveOutcome.NOT_FOUND
                }
            }
            if (outcome == ApproveOutcome.APPROVED_FULL) {
                Toast.makeText(
                    this@MainActivity,
                    "Too many approved apps. Revoke one first.",
                    Toast.LENGTH_LONG
                ).show()
            }
            refreshDebugSection(force = true)
        }
    }

    private fun revokeDebugApp(entry: RelayAppEntry) {
        lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                try {
                    RelayHub.core(this@MainActivity).registry
                        .revoke(entry.packageName, entry.certDigest)
                } catch (_: Exception) {
                }
            }
            refreshDebugSection(force = true)
        }
    }

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}
