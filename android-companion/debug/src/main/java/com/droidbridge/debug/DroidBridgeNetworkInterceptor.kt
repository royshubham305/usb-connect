package com.droidbridge.debug

import okhttp3.Interceptor
import okhttp3.Response

/**
 * Opt in OkHttp capture for debug builds. Add it to your own client:
 *
 * ```kotlin
 * val client = OkHttpClient.Builder()
 *     .addInterceptor(DroidBridgeNetworkInterceptor())
 *     .build()
 * ```
 *
 * Records method, host and path with query values stripped, status code,
 * duration and byte counts when known. Never headers, never bodies, never
 * tokens. OkHttp is a compile only dependency of this SDK, so the host app
 * provides its own OkHttp version. Recording failures never break the call.
 */
class DroidBridgeNetworkInterceptor : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val startedNs = System.nanoTime()
        try {
            val response = chain.proceed(request)
            record(
                method = request.method,
                url = request.url.toString(),
                statusCode = response.code,
                durationMs = elapsedMs(startedNs),
                requestBytes = request.body?.contentLength(),
                responseBytes = response.body?.contentLength(),
                failureType = null
            )
            return response
        } catch (error: Exception) {
            record(
                method = request.method,
                url = request.url.toString(),
                statusCode = null,
                durationMs = elapsedMs(startedNs),
                requestBytes = request.body?.contentLength(),
                responseBytes = null,
                failureType = error.javaClass.simpleName
            )
            throw error
        }
    }

    private fun elapsedMs(startedNs: Long): Long =
        ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(0L)

    private fun record(
        method: String,
        url: String,
        statusCode: Int?,
        durationMs: Long,
        requestBytes: Long?,
        responseBytes: Long?,
        failureType: String?
    ) {
        try {
            DroidBridge.recordNetwork(
                method = method,
                url = url,
                statusCode = statusCode,
                durationMs = durationMs,
                requestBytes = requestBytes,
                responseBytes = responseBytes,
                failureType = failureType
            )
        } catch (_: Exception) {
            // Capture must never break the host app network call.
        }
    }
}
