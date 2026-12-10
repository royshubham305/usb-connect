package com.droidbridge.companion

import android.Manifest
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
import com.droidbridge.companion.screen.ScreenCapture
import com.droidbridge.companion.screen.ScreenCaptureService
import com.droidbridge.companion.service.BridgeForegroundService
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private lateinit var binding: ActivityMainBinding

    private val notifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* start regardless; service still runs, notif may be hidden on 13+ if denied */ }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            ScreenCaptureService.start(this, result.resultCode, result.data!!)
            binding.screenStatusText.text = "Screen sharing: starting..."
        } else {
            binding.screenStatusText.text = "Screen sharing: permission denied"
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.startButton.setOnClickListener {
            ensureNotificationPermission()
            BridgeForegroundService.start(this)
        }
        binding.stopButton.setOnClickListener {
            BridgeForegroundService.stop(this)
        }
        binding.refreshCodeButton.setOnClickListener {
            BridgeForegroundService.regenerateCode(this)
        }
        binding.startScreenButton.setOnClickListener {
            ensureNotificationPermission()
            val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            screenCaptureLauncher.launch(mgr.createScreenCaptureIntent())
        }
        binding.stopScreenButton.setOnClickListener {
            ScreenCaptureService.stop(this)
            binding.screenStatusText.text = "Screen sharing: stopped"
        }

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch {
                    BridgeForegroundService.running.collect { running ->
                        binding.statusText.text = if (running) "Server: RUNNING (port 8765)" else "Server: stopped"
                        binding.startButton.isEnabled = !running
                        binding.stopButton.isEnabled = running
                    }
                }
                launch {
                    BridgeForegroundService.pairingCode.collect { code ->
                        binding.pairingCodeText.text = "Pairing code: $code"
                    }
                }
                launch {
                    BridgeForegroundService.addressText.collect { addr ->
                        binding.addressText.text = "Address:\n$addr"
                    }
                }
                launch {
                    BridgeForegroundService.lastPairedClient.collect { name ->
                        binding.pairedClientText.text = "Paired client: ${name ?: "none"}"
                    }
                }
                launch {
                    BridgeForegroundService.lastApkStatus.collect { status ->
                        binding.lastApkText.text = status
                    }
                }
                launch {
                    BridgeForegroundService.logLines.collect { lines ->
                        binding.logText.text = if (lines.isEmpty()) "No events yet." else lines.joinToString("\n")
                    }
                }
                launch {
                    while (true) {
                        val running = ScreenCapture.isRunning()
                        val fresh = ScreenCapture.hasFreshFrame()
                        binding.screenStatusText.text = when {
                            running && fresh -> "Screen sharing: LIVE (${ScreenCapture.width}x${ScreenCapture.height})"
                            running -> "Screen sharing: starting..."
                            else -> "Screen sharing: stopped"
                        }
                        delay(1000)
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
