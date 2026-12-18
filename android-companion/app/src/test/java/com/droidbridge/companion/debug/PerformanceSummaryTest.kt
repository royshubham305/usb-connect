package com.droidbridge.companion.debug

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PerformanceSummaryTest {

    private fun payload(json: String): JsonObject =
        Json.parseToJsonElement(json).jsonObject

    @Test
    fun summarizeComputesHeapAndCpuMinMaxAverage() {
        val summary = PerfSummaryCalculator.summarize(
            listOf(
                payload("""{"heapUsedBytes":100,"cpuPercent":10.0}"""),
                payload("""{"heapUsedBytes":300,"cpuPercent":30.0}"""),
                payload("""{"heapUsedBytes":200,"cpuPercent":20.0}""")
            )
        )
        assertEquals(3, summary.sampleCount)
        assertEquals(100L, summary.heap?.minBytes)
        assertEquals(300L, summary.heap?.maxBytes)
        assertEquals(200.0, summary.heap?.averageBytes ?: -1.0, 0.001)
        assertEquals(10.0, summary.cpu?.minPercent ?: -1.0, 0.001)
        assertEquals(30.0, summary.cpu?.maxPercent ?: -1.0, 0.001)
        assertEquals(20.0, summary.cpu?.averagePercent ?: -1.0, 0.001)
    }

    @Test
    fun summarizeEmptyWindowIsPlainNulls() {
        val summary = PerfSummaryCalculator.summarize(emptyList())
        assertEquals(0, summary.sampleCount)
        assertNull(summary.heap)
        assertNull(summary.cpu)
    }

    @Test
    fun summarizeReadsAliasFieldsAndStringNumbers() {
        val summary = PerfSummaryCalculator.summarize(
            listOf(
                payload("""{"javaHeapUsedBytes":1000,"processCpuPercent":5.5}"""),
                payload("""{"heapUsed":"3000","cpuPercent":"15.5"}"""),
                payload("""{"javaHeapUsed":2000,"cpuUsagePercent":10.5}""")
            )
        )
        assertEquals(3, summary.sampleCount)
        assertEquals(1000L, summary.heap?.minBytes)
        assertEquals(3000L, summary.heap?.maxBytes)
        assertEquals(2000.0, summary.heap?.averageBytes ?: -1.0, 0.001)
        assertEquals(5.5, summary.cpu?.minPercent ?: -1.0, 0.001)
        assertEquals(15.5, summary.cpu?.maxPercent ?: -1.0, 0.001)
        assertEquals(10.5, summary.cpu?.averagePercent ?: -1.0, 0.001)
    }

    @Test
    fun summarizeSkipsMissingAndInvalidValuesPerFigure() {
        val summary = PerfSummaryCalculator.summarize(
            listOf(
                payload("""{"heapUsedBytes":500}"""),
                payload("""{"cpuPercent":25.0}"""),
                payload("""{"heapUsedBytes":-5,"cpuPercent":-1.0}"""),
                payload("""{"heapUsedBytes":null,"cpuPercent":null}"""),
                payload("""{"message":"no figures here"}""")
            )
        )
        // Every sample counts in the window, figures use readable values.
        assertEquals(5, summary.sampleCount)
        assertEquals(500L, summary.heap?.minBytes)
        assertEquals(500L, summary.heap?.maxBytes)
        assertEquals(500.0, summary.heap?.averageBytes ?: -1.0, 0.001)
        assertEquals(25.0, summary.cpu?.averagePercent ?: -1.0, 0.001)
    }

    @Test
    fun summarizeWithNoReadableFiguresKeepsNulls() {
        val summary = PerfSummaryCalculator.summarize(
            listOf(payload("""{"threadCount":12}"""))
        )
        assertEquals(1, summary.sampleCount)
        assertNull(summary.heap)
        assertNull(summary.cpu)
    }

    @Test
    fun payloadOfReadsEnvelopePayload() {
        val event = """{"type":"PERF_SAMPLE","payload":{"heapUsedBytes":42}}"""
        assertEquals(42L, PerfSummaryCalculator.payloadOf(event)?.let {
            PerfSummaryCalculator.heapUsedBytes(it)
        })
        assertNull(PerfSummaryCalculator.payloadOf("not json"))
    }

    @Test
    fun networkFailureRule() {
        // Failure type present counts, whatever the status says.
        assertTrue(NetworkFailure.isFailure(payload(
            """{"failureType":"UnknownHostException","statusCode":0}"""
        )))
        assertTrue(NetworkFailure.isFailure(payload(
            """{"failureType":"SocketTimeoutException","statusCode":200}"""
        )))
        // Status 0 (no response) and 400 or above count on their own.
        assertTrue(NetworkFailure.isFailure(payload("""{"statusCode":0}""")))
        assertTrue(NetworkFailure.isFailure(payload(
            """{"failureType":null,"statusCode":404}"""
        )))
        assertTrue(NetworkFailure.isFailure(payload(
            """{"failureType":"","statusCode":500}"""
        )))
        // Successes, redirects and slow successes do not count.
        assertFalse(NetworkFailure.isFailure(payload(
            """{"failureType":null,"statusCode":200}"""
        )))
        assertFalse(NetworkFailure.isFailure(payload(
            """{"failureType":"","statusCode":302,"durationMs":9000}"""
        )))
        assertFalse(NetworkFailure.isFailure(payload("""{"statusCode":399}""")))
        assertFalse(NetworkFailure.isFailure(payload("""{"durationMs":12}""")))
        assertFalse(NetworkFailure.isFailure(null))
        // Snake case aliases and string status codes read the same way.
        assertTrue(NetworkFailure.isFailure(payload(
            """{"failure_type":"IOException"}"""
        )))
        assertTrue(NetworkFailure.isFailure(payload("""{"status_code":"503"}""")))
        assertFalse(NetworkFailure.isFailure(payload("""{"status_code":201}""")))
    }

    @Test
    fun networkFailureReadsWholeEventEnvelope() {
        val failed = """{"type":"NETWORK","payload":{"statusCode":500}}"""
        val ok = """{"type":"NETWORK","payload":{"statusCode":200}}"""
        assertTrue(NetworkFailure.isFailureEvent(failed))
        assertFalse(NetworkFailure.isFailureEvent(ok))
        assertFalse(NetworkFailure.isFailureEvent("not json"))
    }
}
