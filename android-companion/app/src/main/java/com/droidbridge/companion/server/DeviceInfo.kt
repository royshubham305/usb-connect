package com.droidbridge.companion.server

import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.os.StatFs
import kotlinx.serialization.Serializable
import java.io.File
import java.net.NetworkInterface

@Serializable
data class DeviceInfo(
    val name: String,
    val model: String,
    val manufacturer: String,
    val androidVersion: String,
    val sdkInt: Int,
    val abi: String,
    val batteryPercent: Int?,
    val freeStorageMb: Long,
    val addresses: List<String>,
    val appVersion: String
)

object DeviceInfoProvider {
    fun collect(context: Context, appVersion: String): DeviceInfo {
        val battery = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryPct = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
            ?.takeIf { it in 0..100 }
        val stat = StatFs(context.filesDir.absolutePath)
        val freeMb = (stat.availableBlocksLong * stat.blockSizeLong) / (1024 * 1024)
        return DeviceInfo(
            name = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
            model = Build.MODEL ?: "unknown",
            manufacturer = Build.MANUFACTURER ?: "unknown",
            androidVersion = Build.VERSION.RELEASE ?: "unknown",
            sdkInt = Build.VERSION.SDK_INT,
            abi = Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown",
            batteryPercent = batteryPct,
            freeStorageMb = freeMb,
            addresses = listLocalAddresses(),
            appVersion = appVersion
        )
    }

    fun listLocalAddresses(): List<String> {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            interfaces.toList().flatMap { iface ->
                if (!iface.isUp || iface.isLoopback) emptyList()
                else iface.inetAddresses.toList()
                    .filter { !it.isLoopbackAddress && it is java.net.Inet4Address }
                    .map { it.hostAddress ?: "" }
                    .filter { it.isNotBlank() }
            }.distinct()
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun bestHotspotAddress(): String? {
        val addrs = listLocalAddresses()
        // Common Android hotspot gateway addresses the phone assigns to itself.
        val preferred = listOf("192.168.43.1", "192.168.49.1", "172.20.10.1", "10.0.0.1")
        return preferred.firstOrNull { it in addrs } ?: addrs.firstOrNull()
    }
}
