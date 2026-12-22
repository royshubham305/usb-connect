package com.droidbridge.godot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GodotMappingTest {

    @Test
    fun levelIsNormalizedAndUnknownFallsBackToInfo() {
        assertEquals("ERROR", GodotMapping.normalizeLevel("error"))
        assertEquals("WARN", GodotMapping.normalizeLevel(" warn "))
        assertEquals("INFO", GodotMapping.normalizeLevel("chatty"))
        assertEquals("INFO", GodotMapping.normalizeLevel(""))
    }

    @Test
    fun networkSentinelsBecomeNulls() {
        val args = GodotMapping.networkArgs(
            method = "get",
            url = " https://example.com/path?token=secret ",
            statusCode = -1,
            durationMs = -5,
            requestBytes = -1,
            responseBytes = 512,
            failureType = "  "
        )
        assertEquals("GET", args.method)
        assertEquals("https://example.com/path?token=secret", args.url)
        assertNull(args.statusCode)
        assertEquals(0L, args.durationMs)
        assertNull(args.requestBytes)
        assertEquals(512L, args.responseBytes)
        assertNull(args.failureType)
    }

    @Test
    fun networkRealValuesPassThrough() {
        val args = GodotMapping.networkArgs(
            method = "POST",
            url = "https://example.com/save",
            statusCode = 500,
            durationMs = 1234,
            requestBytes = 100,
            responseBytes = 0,
            failureType = "UnknownHostException"
        )
        assertEquals(500, args.statusCode)
        assertEquals(1234L, args.durationMs)
        assertEquals(100L, args.requestBytes)
        assertEquals(0L, args.responseBytes)
        assertEquals("UnknownHostException", args.failureType)
    }

    @Test
    fun captureDefaultsAreFilled() {
        val args = GodotMapping.captureArgs("", "", " ")
        assertEquals("GDScript error", args.message)
        assertEquals("", args.stackTrace)
        assertEquals("godot", args.source)
    }

    @Test
    fun relayStateKeysMatchTheWrapperContract() {
        val map = GodotMapping.relayStateMap("connected", 12, 3, "0.3.0-alpha.8")
        assertEquals(
            listOf("state", "delivered", "waiting", "sdk_version"),
            map.keys.toList()
        )
        assertEquals("connected", map["state"])
        assertEquals(12, map["delivered"])
        assertEquals(3, map["waiting"])
        assertEquals("0.3.0-alpha.8", map["sdk_version"])
    }
}
